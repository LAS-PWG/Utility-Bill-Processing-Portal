import {
  AccountAdvanceSummary,
  AccountLedgerRow,
  AccountLookupEntry,
  AccountMigrationClearStageResult,
  AccountMigrationCommitResult,
  AccountMigrationInspectResult,
  AccountMigrationStageResult,
  AccountStatusEntry,
  AccountUsageEntry,
  BillerRecord,
  BillingWorkspaceSnapshot,
  CreateRfpLineInput,
  CreateRfpPayload,
  CvOrRecord,
  DEFAULT_CV_OR_HEADERS,
  DEFAULT_ONLINE_PAYMENT_HEADERS,
  DEFAULT_RFP_HEADERS,
  DuplicateMatch,
  EBankingLookupEntry,
  EXTERNAL_OUTBOUND_SHEET_NAME,
  EXTERNAL_OUTBOUND_SPREADSHEET_ID,
  EncodeOrEntryInput,
  ExternalOutboundSyncResult,
  ForProcessItem,
  MasterAccountRecord,
  MasterAccountSnapshotRow,
  MigratedBillRecord,
  OPERATIONAL_BILLING_TABS,
  OnlinePaymentOverride,
  OnlinePaymentRecord,
  OnlineReplenishmentRecord,
  OutboundFreezeInfo,
  PartialPaymentTranche,
  PayMethodLookupEntry,
  Phase2SchemaInspection,
  PrfInboundBridgeSnapshot,
  PrfInboundPaidRow,
  RfpBatchGroup,
  RfpFormatTemplate,
  RfpRecord,
  RfpStage,
  SOA_ACTIVE_TRANSACTION_TYPES,
  SOA_CANCELLED_TYPE,
  SOA_CONTEST_EXTRA_HEADERS,
  SOA_DEFER_EXTRA_HEADERS,
  SOA_LOSS_EXTRA_HEADERS,
  SOA_MONTH_OPTIONS,
  SOA_ONE_OFF_HEADER,
  SOA_SHEET_HEADERS,
  SiteLookupEntry,
  SoaBillingTreatment,
  SoaBillingTreatmentInfo,
  SoaFormValues,
  SoaLifecycleStatus,
  SoaRecord,
  TransferRfpTargetInput,
  TransitoryClearSandboxResult,
  TransitoryCutoverBucket,
  TransitoryCutoverItem,
  TransitoryCutoverWriteItem,
  TransitoryPromoteResult,
  TransitorySandboxSnapshot,
  TransitoryStageResult,
  TwoLevelRfpCheckLine,
  TwoLevelRfpCheckResult,
  WipeOperationalTestDataResult,
  WipeableTestTab,
  isAdvancePaymentType,
  isCancelledSoaType,
  isNonBillConnectedSoaType,
} from '../types/billing';
import { buildAuditMeta } from './auditLogService';
import { emitBillingSnapshotUpdate } from '../utils/snapshotBus';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from './sheetsDatabase';
import { parseSpecialRulesFromRawTab } from './specialRulesService';
import {
  compileSmartSearchCached,
  matchesSmartSearch,
  SmartSearchTarget,
} from '../utils/smartSearch';

/**
 * Canonical composite key for an RFP batch: (Developer + RFP No).
 * RFP numbers may repeat across DIFFERENT developers, but never within the SAME developer.
 */
export function buildRfpCompositeKey(
  developer: string | undefined,
  rfpNo: string | undefined
): string {
  const dev = (developer || '').trim().toLowerCase();
  const num = (rfpNo || '').trim().toLowerCase();
  return `${dev}|${num}`;
}

export function isSameRfpIdentity(
  a: { developer?: string; rfpNo?: string },
  b: { developer?: string; rfpNo?: string }
): boolean {
  const numA = (a.rfpNo || '').trim().toLowerCase();
  const numB = (b.rfpNo || '').trim().toLowerCase();
  if (!numA || numA !== numB) return false;
  const devA = (a.developer || '').trim().toLowerCase();
  const devB = (b.developer || '').trim().toLowerCase();
  if (!devA || !devB) return true;
  return devA === devB;
}

function getCvOrForRfp(
  cvOrByKey: Map<string, CvOrRecord[]>,
  developer: string | undefined,
  rfpNo: string | undefined
): CvOrRecord[] {
  const num = (rfpNo || '').trim().toLowerCase();
  if (!num) return [];
  const dev = (developer || '').trim().toLowerCase();
  const exact = cvOrByKey.get(`${dev}|${num}`) || [];
  if (!dev) return exact;
  const legacyNoDev = cvOrByKey.get(`|${num}`) || [];
  if (legacyNoDev.length === 0) return exact;
  if (exact.length === 0) return legacyNoDev;
  return [...exact, ...legacyNoDev];
}

interface RawSheetRow {
  rowIndex: number;
  values: string[];
  links?: Record<string, string>;
}

interface RawOperationalTabData {
  sheetName: string;
  missing?: boolean;
  headerRowIndex: number;
  headers: string[];
  totalRows: number;
  rows: RawSheetRow[];
}

const UNREADABLE_MARKERS = new Set([
  'unreadable',
  '#n/a',
  '#ref!',
  '#value!',
  '#error!',
  '#name?',
  'error',
]);

const BLANK_OPTIONAL_MARKERS = new Set([
  'not on bill',
  'n/a',
  'na',
  'none',
  'null',
  '-',
  '--',
]);

const MONTH_ALIAS_MAP: Record<string, string> = {
  '1': 'January',
  '01': 'January',
  jan: 'January',
  january: 'January',
  '2': 'February',
  '02': 'February',
  feb: 'February',
  february: 'February',
  '3': 'March',
  '03': 'March',
  mar: 'March',
  march: 'March',
  '4': 'April',
  '04': 'April',
  apr: 'April',
  april: 'April',
  '5': 'May',
  '05': 'May',
  may: 'May',
  '6': 'June',
  '06': 'June',
  jun: 'June',
  june: 'June',
  '7': 'July',
  '07': 'July',
  jul: 'July',
  july: 'July',
  '8': 'August',
  '08': 'August',
  aug: 'August',
  august: 'August',
  '9': 'September',
  '09': 'September',
  sep: 'September',
  sept: 'September',
  september: 'September',
  '10': 'October',
  oct: 'October',
  october: 'October',
  '11': 'November',
  nov: 'November',
  november: 'November',
  '12': 'December',
  dec: 'December',
  december: 'December',
};

/* ======================= NORMALIZATION HELPERS ======================= */

export function isUnreadableText(raw: string | undefined): boolean {
  const norm = (raw || '').trim().toLowerCase();
  if (!norm) return false;
  return UNREADABLE_MARKERS.has(norm) || norm.includes('unreadable');
}

export function isNotOnBillOrBlank(raw: string | undefined): boolean {
  const norm = (raw || '').trim().toLowerCase();
  if (!norm) return true;
  return BLANK_OPTIONAL_MARKERS.has(norm) || isUnreadableText(norm);
}

export function extractBaseAccountNo(rawAccount: string): string {
  const trimmed = (rawAccount || '').trim();
  if (!trimmed) return '';
  if (trimmed.includes('_')) {
    return trimmed.split('_')[0].trim();
  }
  return trimmed;
}

export function normalizeAccountKey(rawAccount: string): string {
  return extractBaseAccountNo(rawAccount).replace(/\s+/g, '').toLowerCase();
}

/**
 * Compact alphanumeric normalizer for account search so users can type
 * `1234-5678`, `1234 5678`, or `12345678` interchangeably.
 */
export function normalizeAccountSearchDigits(raw: string): string {
  return (raw || '').replace(/[\s\-_./#]+/g, '').toLowerCase();
}

const accountSearchIndexCache = new WeakMap<BillingWorkspaceSnapshot, Map<string, string>>();

function buildAccountSearchIndex(snapshot: BillingWorkspaceSnapshot): Map<string, string> {
  const cached = accountSearchIndexCache.get(snapshot);
  if (cached) return cached;

  const tokenSetsByKey = new Map<string, Set<string>>();

  const addGroup = (rawValues: Array<string | undefined | null>) => {
    const cleaned = rawValues.map((v) => (v || '').trim()).filter(Boolean);
    if (cleaned.length === 0) return;

    const groupKeys = new Set<string>();
    const groupTokens = new Set<string>();

    const registerRaw = (raw: string) => {
      const lower = raw.toLowerCase();
      groupTokens.add(lower);
      const compact = normalizeAccountSearchDigits(raw);
      if (compact) groupTokens.add(compact);
      const norm = normalizeAccountKey(raw);
      if (norm) {
        groupKeys.add(norm);
        const equiv = snapshot.accountEquivalenceMap?.get(norm);
        if (equiv) {
          for (const eq of equiv) {
            groupKeys.add(eq);
            groupTokens.add(eq);
            const eqCompact = normalizeAccountSearchDigits(eq);
            if (eqCompact) groupTokens.add(eqCompact);
          }
        }
      }
      if (compact) groupKeys.add(compact);
    };

    for (const val of cleaned) {
      registerRaw(val);
    }

    for (const key of groupKeys) {
      let bucket = tokenSetsByKey.get(key);
      if (!bucket) {
        bucket = new Set<string>();
        tokenSetsByKey.set(key, bucket);
      }
      for (const tok of groupTokens) {
        bucket.add(tok);
      }
    }
  };

  for (const acc of snapshot.masterAccounts || []) {
    const vals: Array<string | undefined> = [
      acc.accntId,
      acc.currentAccountNo,
      acc.currentAccountNoAlt,
      ...(acc.linkedAccountNos || []),
      ...(acc.previousAccountNos || []),
    ];
    for (const snap of acc.snapshots || []) {
      if (snap.accountNo) vals.push(snap.accountNo);
      if (snap.accountNoAlt) vals.push(snap.accountNoAlt);
    }
    addGroup(vals);
  }

  for (const lookup of Object.values(snapshot.accountLookups || {})) {
    if (!lookup) continue;
    addGroup([
      lookup.accntId,
      lookup.accountNo,
      lookup.accountNoAlt,
      ...(lookup.linkedAccountNos || []),
    ]);
  }

  const index = new Map<string, string>();
  for (const [k, set] of tokenSetsByKey.entries()) {
    index.set(k, Array.from(set).join(' '));
  }

  accountSearchIndexCache.set(snapshot, index);
  return index;
}

/**
 * Returns a lowercase space-separated string of all searchable account identifiers
 * (AccntID, primary AccountNo, AccountNoAlt / CAN, historical & linked account numbers,
 * plus punctuation-stripped compact forms) associated with `accountNo`.
 */
export function getAccountSearchText(
  accountNo: string | undefined | null,
  snapshot: BillingWorkspaceSnapshot | null | undefined
): string {
  const raw = (accountNo || '').trim();
  if (!raw) return '';
  const norm = normalizeAccountKey(raw);
  const compact = normalizeAccountSearchDigits(raw);
  if (snapshot) {
    const index = buildAccountSearchIndex(snapshot);
    const hit = (norm ? index.get(norm) : undefined) || (compact ? index.get(compact) : undefined);
    if (hit) return hit;
  }
  const lower = raw.toLowerCase();
  return compact && compact !== lower ? `${lower} ${compact}` : lower;
}

function collectAccountAliasText(
  accountNos: string | Array<string | undefined | null> | undefined | null,
  snapshot: BillingWorkspaceSnapshot | null | undefined
): string {
  if (!accountNos) return '';
  if (typeof accountNos === 'string') {
    return getAccountSearchText(accountNos, snapshot);
  }
  const parts: string[] = [];
  for (const a of accountNos) {
    if (!a) continue;
    const t = getAccountSearchText(a, snapshot);
    if (t) parts.push(t);
  }
  return parts.join(' ');
}

export type SmartSearchMeta = Omit<SmartSearchTarget, 'haystack'>;

/**
 * Smart search helper that checks `baseHaystack` plus every referenced account number's
 * Alt Account No (CAN), AccntID, and linked/historical account aliases from `snapshot`
 * (including punctuation-insensitive matching, AND/OR/NOT, comma multi-account,
 * HAS/NO flags, amount comparisons, due-date urgency, and field prefixes).
 */
export function matchesAccountAwareQuery(
  baseHaystack: string,
  accountNos: string | Array<string | undefined | null> | undefined | null,
  rawQuery: string,
  snapshot: BillingWorkspaceSnapshot | null | undefined,
  smartMeta?: SmartSearchMeta
): boolean {
  const compiled = compileSmartSearchCached(rawQuery);
  if (compiled.isEmpty) return true;

  const accText = collectAccountAliasText(accountNos, snapshot);
  const combinedHaystack = accText ? `${baseHaystack} ${accText}` : baseHaystack;
  if (smartMeta) {
    return matchesSmartSearch(compiled, {
      ...smartMeta,
      haystack: combinedHaystack,
      fields: accText
        ? {
            ...smartMeta.fields,
            acc: smartMeta.fields?.acc ? `${smartMeta.fields.acc} ${accText}` : accText,
          }
        : smartMeta.fields,
    });
  }
  return matchesSmartSearch(compiled, {
    haystack: combinedHaystack,
    fields: accText ? { acc: accText } : undefined,
  });
}

/**
 * Multi-token Smart Search helper with alt-account & punctuation-insensitive matching.
 */
export function matchesAccountAwareTokens(
  baseHaystack: string,
  accountNos: string | Array<string | undefined | null> | undefined | null,
  rawQuery: string,
  snapshot: BillingWorkspaceSnapshot | null | undefined,
  smartMeta?: SmartSearchMeta
): boolean {
  return matchesAccountAwareQuery(baseHaystack, accountNos, rawQuery, snapshot, smartMeta);
}

/**
 * Lightweight alt-account Smart Search matcher for workspaces that carry a plain
 * `Record<string, string>` map (e.g. Online Payment Desk `accountAltMap`)
 * rather than a full `BillingWorkspaceSnapshot`.
 */
export function matchesAccountAltMap(
  baseHaystack: string,
  accountNos: string | Array<string | undefined | null> | undefined | null,
  rawQuery: string,
  accountAltMap: Record<string, string> | undefined,
  smartMeta?: SmartSearchMeta
): boolean {
  const compiled = compileSmartSearchCached(rawQuery);
  if (compiled.isEmpty) return true;

  const list = !accountNos
    ? []
    : typeof accountNos === 'string'
      ? [accountNos]
      : accountNos.filter((a): a is string => Boolean(a));

  const extraParts: string[] = [];
  for (const raw of list) {
    const norm = normalizeAccountKey(raw);
    const compact = normalizeAccountSearchDigits(raw);
    if (compact) extraParts.push(compact);
    const aliasBlob =
      (accountAltMap && ((norm && accountAltMap[norm]) || (compact && accountAltMap[compact]))) || '';
    if (aliasBlob) extraParts.push(aliasBlob);
  }
  const accText = extraParts.join(' ');
  const combinedHaystack = accText ? `${baseHaystack} ${accText}` : baseHaystack;
  if (smartMeta) {
    return matchesSmartSearch(compiled, {
      ...smartMeta,
      haystack: combinedHaystack,
      fields: accText
        ? {
            ...smartMeta.fields,
            acc: smartMeta.fields?.acc ? `${smartMeta.fields.acc} ${accText}` : accText,
          }
        : smartMeta.fields,
    });
  }
  return matchesSmartSearch(compiled, {
    haystack: combinedHaystack,
    fields: accText ? { acc: accText } : undefined,
  });
}

/**
 * Given a free-text search query (which might be an Alt Account No / CAN, AccntID, or old Account No),
 * returns all equivalent primary/linked account numbers from `snapshot` so free-text views
 * (like Activity Log and Approvals) can match records mentioning the primary account number.
 */
export function expandQueryWithEquivalentAccounts(
  rawQuery: string,
  snapshot: BillingWorkspaceSnapshot | null | undefined
): string[] {
  const q = (rawQuery || '').trim().toLowerCase();
  if (!q) return [];
  const terms = new Set<string>([q]);
  if (!snapshot) return [q];

  const qCompact = normalizeAccountSearchDigits(q);
  if (qCompact.length < 3) return [q];

  for (const acc of snapshot.masterAccounts || []) {
    const candidates = [
      acc.accntId,
      acc.currentAccountNo,
      acc.currentAccountNoAlt,
      ...(acc.linkedAccountNos || []),
      ...(acc.previousAccountNos || []),
      ...(acc.snapshots || []).flatMap((s) => [s.accountNo, s.accountNoAlt]),
    ].filter((v): v is string => Boolean(v && v.trim()));

    const hit = candidates.some((c) => {
      const low = c.trim().toLowerCase();
      if (low.includes(q)) return true;
      const comp = normalizeAccountSearchDigits(c);
      return Boolean(comp && comp.includes(qCompact));
    });
    if (hit) {
      for (const c of candidates) {
        const low = c.trim().toLowerCase();
        if (low.length >= 3) terms.add(low);
      }
    }
  }
  return Array.from(terms);
}

export function normalizeMonthName(rawMonth: string): string {
  const norm = (rawMonth || '').trim().toLowerCase();
  if (!norm) return '';
  return MONTH_ALIAS_MAP[norm] || rawMonth.trim();
}

export function normalizeYearValue(rawYear: string): string {
  const match = /\b(20\d{2})\b/.exec((rawYear || '').trim());
  return match ? match[1] : (rawYear || '').trim();
}

export function parseBillMonthValue(raw: string | undefined): string {
  if (isNotOnBillOrBlank(raw)) return '';
  const trimmed = (raw || '').trim();
  const direct = normalizeMonthName(trimmed);
  if (SOA_MONTH_OPTIONS.some((m) => m.toLowerCase() === direct.toLowerCase())) {
    return SOA_MONTH_OPTIONS.find((m) => m.toLowerCase() === direct.toLowerCase()) || direct;
  }
  // Check if string contains a month name or abbreviation (e.g. "December 2026" or "Dec-2026")
  const lower = trimmed.toLowerCase();
  for (const month of SOA_MONTH_OPTIONS) {
    if (lower.includes(month.toLowerCase()) || lower.includes(month.slice(0, 3).toLowerCase())) {
      return month;
    }
  }
  // Check if it is a parseable date string (e.g. "12/1/2026")
  const iso = parseSheetDateToIso(trimmed);
  if (iso) {
    const mMatch = /^\d{4}-(\d{2})-/.exec(iso);
    if (mMatch) {
      const idx = Number(mMatch[1]) - 1;
      if (idx >= 0 && idx < 12) return SOA_MONTH_OPTIONS[idx];
    }
  }
  return '';
}

export function parseBillYearValue(raw: string | undefined): string {
  if (isNotOnBillOrBlank(raw)) return '';
  const trimmed = (raw || '').trim();
  const yrMatch = /\b(20\d{2})\b/.exec(trimmed);
  if (yrMatch) return yrMatch[1];
  const iso = parseSheetDateToIso(trimmed);
  if (iso) {
    const isoMatch = /^(\d{4})-/.exec(iso);
    if (isoMatch) return isoMatch[1];
  }
  return '';
}

export function normalizeTypeKey(rawType: string): string {
  return (rawType || '').trim().toLowerCase();
}

export function normalizePayeeLookupKey(rawPayee: string): string {
  return (rawPayee || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function lookupRecommendedPayMethod(
  payee: string | undefined,
  recommendedPayMethodMap: Record<string, string>
): string {
  const trimmed = (payee || '').trim();
  if (!trimmed) return '';
  const exact = recommendedPayMethodMap[trimmed.toLowerCase()];
  if (exact) return exact;
  const norm = normalizePayeeLookupKey(trimmed);
  if (norm && recommendedPayMethodMap[norm]) {
    return recommendedPayMethodMap[norm];
  }
  return '';
}

export function isOnlinePayMethod(payMethod: string | undefined): boolean {
  return (payMethod || '').trim().toLowerCase().includes('online');
}

export function isMovedToChequeStatus(status: string | undefined): boolean {
  const norm = (status || '').trim().toLowerCase();
  return (
    norm.includes('moved to cheque') ||
    norm.includes('moved to check') ||
    norm === 'cheque' ||
    norm.includes('cancelled (zero bill)') ||
    norm === 'zero bill'
  );
}

export function isPaidOnlineStatus(status: string | undefined): boolean {
  const norm = (status || '').trim().toLowerCase();
  return norm === 'paid' || norm.includes('paid') || norm.includes('liquidat');
}

/**
 * Authoritative check for whether an Online_Payment row has genuinely been paid online
 * (ready for Liquidation RFP / For RFP).
 *
 * Guardrail for 2026 Cutover migrated PRF rows (SOA ID starting with "MIG-"):
 * Older cutover promotions defaulted Status = "Paid" even when the bill had not been paid yet.
 * Migrated rows are therefore treated as Paid Online ONLY when real payment evidence exists
 * (Payment Date, Paid By, Payment Ref, or Actual Amount Paid) or when already tagged
 * Liquidated / RFP Created. Unpaid migrated PRFs stay in "To Pay / Queued Online".
 */
export function isOnlinePaymentRecordPaid(
  row:
    | Pick<
        OnlinePaymentRecord,
        'soaId' | 'status' | 'paymentDate' | 'paidBy' | 'paymentRef' | 'actualAmountPaid'
      >
    | undefined
): boolean {
  if (!row) return false;
  if (isMovedToChequeStatus(row.status)) return false;
  const stLow = (row.status || '').trim().toLowerCase();
  // Consolidated older stack rows stay false here so For RFP / Create RFP / KPI peso sums never double-count.
  if (stLow.includes('consolidated into') || stLow.includes('cancel') || stLow.includes('tagged as loss')) return false;
  // Partially Paid Online rows stay in To Pay until the final tranche settles the bill.
  if (stLow.includes('partially paid')) return false;

  const hasPaymentEvidence = Boolean(
    (row.paymentDate && row.paymentDate.trim() !== '') ||
      (row.paidBy && row.paidBy.trim() !== '') ||
      (row.paymentRef && row.paymentRef.trim() !== '') ||
      (row.actualAmountPaid && row.actualAmountPaid.trim() !== '')
  );
  if (hasPaymentEvidence) return true;

  if (isMigratedSoaId(row.soaId)) {
    return stLow.includes('liquidat') || stLow.includes('rfp created');
  }
  return isPaidOnlineStatus(row.status);
}

/**
 * True when an Online_Payment row is an older stacked month consolidated into a newer SOA's payment
 * (supports both legacy `"Consolidated into Mar 2026"` and explicit `"Paid Online (Consolidated into Mar 2026)"`,
 * `"RFP Created (Consolidated into Mar 2026)"`, and `"Paid & Liquidated (Consolidated into Mar 2026)"`).
 */
export function isConsolidatedOnlinePaymentStatus(status: string | undefined): boolean {
  return /consolidated\s+into/i.test(status || '');
}

/**
 * True when an Online_Payment row is settled via online payment — EITHER as the primary Paid Online row
 * OR as an older stacked month consolidated into a newer month's online payment.
 * Use this for lifecycle status, Bill Intake prior-month checks, and integrity checks
 * (while keeping `isOnlinePaymentRecordPaid` strictly for billable/non-double-counted rows).
 */
export function isPartiallyPaidOnlineStatus(status: string | undefined): boolean {
  return (status || '').trim().toLowerCase().includes('partially paid');
}

export function parsePartialPaymentTranches(rawJson?: string): PartialPaymentTranche[] {
  const s = (rawJson || '').trim();
  if (!s) return [];
  try {
    const parsed = JSON.parse(s);
    if (!Array.isArray(parsed)) return [];
    const out: PartialPaymentTranche[] = [];
    for (let i = 0; i < parsed.length; i++) {
      const it = parsed[i] || {};
      const amount = Number(it.amount ?? 0);
      if (!(amount > 0)) continue;
      out.push({
        id: String(it.id || `TR-${i + 1}`),
        paymentDate: String(it.paymentDate || '').trim(),
        amount: Math.round(amount * 100) / 100,
        transactionFee: Math.round(Math.max(0, Number(it.transactionFee ?? 0)) * 100) / 100,
        transferFee: Math.round(Math.max(0, Number(it.transferFee ?? 0)) * 100) / 100,
        sourceFund: String(it.sourceFund || '').trim(),
        paymentRef: String(it.paymentRef || '').trim(),
        paidBy: String(it.paidBy || '').trim(),
        remarks: String(it.remarks || '').trim(),
      });
    }
    return out;
  } catch {
    return [];
  }
}

export function getPartialPaymentSummary(
  row: Pick<
    OnlinePaymentRecord,
    'status' | 'actualAmountPaid' | 'transactionFee' | 'transferFee' | 'partialPaymentsJson' | 'cells'
  >,
  payableAmount: number
): {
  tranches: PartialPaymentTranche[];
  paidSoFar: number;
  remainingBalance: number;
  txFeesSoFar: number;
  trFeesSoFar: number;
  isPartial: boolean;
} {
  const rawJson =
    row.partialPaymentsJson ||
    row.cells?.['Partial Payments JSON'] ||
    row.cells?.['PartialPaymentsJSON'] ||
    '';
  const tranches = parsePartialPaymentTranches(rawJson);
  const isPartialStatus = isPartiallyPaidOnlineStatus(row.status);
  let paidSoFar = 0;
  let txFeesSoFar = 0;
  let trFeesSoFar = 0;
  if (tranches.length > 0) {
    for (const t of tranches) {
      paidSoFar += t.amount;
      txFeesSoFar += t.transactionFee;
      trFeesSoFar += t.transferFee;
    }
  } else if (isPartialStatus) {
    paidSoFar = parseMoneyNumber(row.actualAmountPaid || '') ?? 0;
    txFeesSoFar = parseMoneyNumber(row.transactionFee || '') ?? 0;
    trFeesSoFar = parseMoneyNumber(row.transferFee || '') ?? 0;
  }
  paidSoFar = Math.round(paidSoFar * 100) / 100;
  txFeesSoFar = Math.round(txFeesSoFar * 100) / 100;
  trFeesSoFar = Math.round(trFeesSoFar * 100) / 100;
  const remainingBalance = Math.max(0, Math.round((payableAmount - paidSoFar) * 100) / 100);
  return {
    tranches,
    paidSoFar,
    remainingBalance,
    txFeesSoFar,
    trFeesSoFar,
    isPartial: isPartialStatus || (tranches.length > 0 && remainingBalance > 0.009),
  };
}

export function isOnlinePaymentRecordPaidOrConsolidated(
  row:
    | Pick<
        OnlinePaymentRecord,
        'soaId' | 'status' | 'paymentDate' | 'paidBy' | 'paymentRef' | 'actualAmountPaid'
      >
    | undefined
): boolean {
  if (!row) return false;
  if (isMovedToChequeStatus(row.status)) return false;
  if (isConsolidatedOnlinePaymentStatus(row.status)) return true;
  return isOnlinePaymentRecordPaid(row);
}

/**
 * Extracts the target `{ month, year }` from a consolidated status label such as:
 *   - "Consolidated into March 2026"
 *   - "Paid Online (Consolidated into March 2026)"
 *   - "Paid & Liquidated (Consolidated into Mar 2026)"
 */
export function parseConsolidatedTargetPeriod(
  status: string | undefined
): { month: string; year: string } | null {
  const m = /consolidated\s+into\s+([A-Za-z]+)\s+(\d{4})/i.exec(status || '');
  if (!m) return null;
  const month = normalizeMonthName(m[1]);
  const year = normalizeYearValue(m[2]);
  if (!month || !year) return null;
  return { month, year };
}

/**
 * Parses a comma-separated `CoveredPeriods` cell (e.g. `"January 2026, February 2026, March 2026"`)
 * into normalized `{ month, year }` pairs.
 */
export function parseCoveredPeriodsList(
  coveredPeriods: string | undefined
): Array<{ month: string; year: string }> {
  if (!coveredPeriods || !coveredPeriods.trim()) return [];
  const out: Array<{ month: string; year: string }> = [];
  const seen = new Set<string>();
  for (const part of coveredPeriods.split(/[,;|]+/)) {
    const m = /([A-Za-z]+)\s+(\d{4})/.exec(part.trim());
    if (!m) continue;
    const month = normalizeMonthName(m[1]);
    const year = normalizeYearValue(m[2]);
    if (!month || !year) continue;
    const key = `${year}|${month.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ month, year });
  }
  return out;
}

/**
 * Finds all older stacked `Online_Payment` sibling rows consolidated into `parentOp`
 * (matching same or equivalent account number where the child's status says
 * `Consolidated into <parentOp.month> <parentOp.year>` OR parent's `CoveredPeriods` lists the child period).
 */
export function findConsolidatedSiblingOnlineRows(
  parentOp: OnlinePaymentRecord,
  allOnlineRows: OnlinePaymentRecord[],
  accountEquivalenceMap?: Map<string, Set<string>>
): OnlinePaymentRecord[] {
  const parentAccNorm = normalizeAccountKey(parentOp.accountNo);
  if (!parentAccNorm) return [];
  const equivSet = new Set<string>([parentAccNorm]);
  const mapped = accountEquivalenceMap?.get(parentAccNorm);
  if (mapped) {
    for (const k of mapped) equivSet.add(k);
  }
  const parentMonthLow = normalizeMonthName(parentOp.month).toLowerCase();
  const parentYear = normalizeYearValue(parentOp.year);
  const coveredSet = new Set(
    parseCoveredPeriodsList(parentOp.cells?.CoveredPeriods).map(
      (p) => `${p.year}|${p.month.toLowerCase()}`
    )
  );

  return allOnlineRows.filter((cand) => {
    if (cand.rowIndex === parentOp.rowIndex) return false;
    if (isMovedToChequeStatus(cand.status)) return false;
    if (!isConsolidatedOnlinePaymentStatus(cand.status)) return false;
    const candAccNorm = normalizeAccountKey(cand.accountNo);
    if (!candAccNorm || !equivSet.has(candAccNorm)) return false;

    const target = parseConsolidatedTargetPeriod(cand.status);
    if (
      target &&
      target.year === parentYear &&
      target.month.toLowerCase() === parentMonthLow
    ) {
      return true;
    }
    if (coveredSet.size > 0) {
      const candKey = `${normalizeYearValue(cand.year)}|${normalizeMonthName(cand.month).toLowerCase()}`;
      if (coveredSet.has(candKey)) return true;
    }
    return false;
  });
}

/* ======================= ONLINE RFP PRIOR-STATUS GUARDRAIL STORE ======================= */

const ONLINE_PRIOR_STATUS_STORAGE_KEY = 'ubpp_online_rfp_prior_status_v1';
const ONLINE_PRIOR_STATUS_MAX_ENTRIES = 500;

interface OnlinePriorStatusEntry {
  status: string;
  recordedAt: number;
}

function buildOnlinePriorStatusKey(rfpNo: string, soaId: string, accountNo: string): string {
  const rfp = (rfpNo || '').trim().toLowerCase();
  const idPart = (soaId || accountNo || '').trim().toLowerCase();
  return `${rfp}|${idPart}`;
}

function loadOnlinePriorStatusStore(): Record<string, OnlinePriorStatusEntry> {
  if (typeof window === 'undefined' || !window.localStorage) return {};
  try {
    const raw = window.localStorage.getItem(ONLINE_PRIOR_STATUS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveOnlinePriorStatusStore(store: Record<string, OnlinePriorStatusEntry>): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    const entries = Object.entries(store);
    const trimmed =
      entries.length > ONLINE_PRIOR_STATUS_MAX_ENTRIES
        ? Object.fromEntries(
            entries
              .sort((a, b) => (b[1]?.recordedAt || 0) - (a[1]?.recordedAt || 0))
              .slice(0, ONLINE_PRIOR_STATUS_MAX_ENTRIES)
          )
        : store;
    window.localStorage.setItem(ONLINE_PRIOR_STATUS_STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // ignore storage quota errors
  }
}

function recordOnlinePriorStatuses(
  rfpNo: string,
  rows: Array<{ soaId: string; accountNo: string; priorStatus: string }>
): void {
  if (!rfpNo.trim() || rows.length === 0) return;
  const store = loadOnlinePriorStatusStore();
  const now = Date.now();
  for (const r of rows) {
    const cleanStatus = (r.priorStatus || '').trim() || 'Pending';
    const low = cleanStatus.toLowerCase();
    if (low.includes('rfp') || low.includes('liquidat')) continue;
    const key = buildOnlinePriorStatusKey(rfpNo, r.soaId, r.accountNo);
    if (!key.endsWith('|')) {
      store[key] = { status: cleanStatus, recordedAt: now };
    }
  }
  saveOnlinePriorStatusStore(store);
}

function clearOnlinePriorStatusesForRfp(rfpNo: string): void {
  const prefix = `${(rfpNo || '').trim().toLowerCase()}|`;
  if (prefix === '|') return;
  const store = loadOnlinePriorStatusStore();
  let changed = false;
  for (const key of Object.keys(store)) {
    if (key.startsWith(prefix)) {
      delete store[key];
      changed = true;
    }
  }
  if (changed) saveOnlinePriorStatusStore(store);
}

export interface OnlineCancelRestoreItem {
  op: OnlinePaymentRecord;
  currentStatus: string;
  restoreStatus: string;
  wasUnpaidOverride: boolean;
  source: 'recorded' | 'fallback_paid';
}

export interface OnlineCancelRequeueItem {
  rfpRow: RfpRecord;
  soa?: SoaRecord;
  restoreStatus: string;
  paymentDate: string;
}

export interface CancelRfpImpactPreview {
  soaCount: number;
  onlineRestores: OnlineCancelRestoreItem[];
  /** Online/PRF RFP lines (e.g. promoted MIG-* 2026 PRF RFPs) that have no existing Online_Payment row and will be re-queued as Paid for re-liquidation. */
  onlineRequeues: OnlineCancelRequeueItem[];
  groupedOnlineRestores: Array<{
    restoreStatus: string;
    count: number;
    wasUnpaidOverride: boolean;
  }>;
}

export function previewCancelRfpImpact(
  group: RfpBatchGroup,
  snapshot: BillingWorkspaceSnapshot
): CancelRfpImpactPreview {
  const store = loadOnlinePriorStatusStore();
  const linkedOpRows: OnlinePaymentRecord[] = group.isOnlineLiquidation
    ? (() => {
        const reqIds = new Set(
          group.rows.map((r) => r.requestId.trim().toLowerCase()).filter(Boolean)
        );
        const primaryRows = snapshot.onlinePaymentRows.filter((op) => {
          if (isMovedToChequeStatus(op.status)) return false;
          if (!op.soaId || !reqIds.has(op.soaId.trim().toLowerCase())) return false;
          const stLow = (op.status || '').toLowerCase();
          return stLow.includes('rfp') || stLow.includes('liquidat');
        });
        const seenRowIdx = new Set(primaryRows.map((p) => p.rowIndex));
        const allRows = [...primaryRows];
        for (const parent of primaryRows) {
          const siblings = findConsolidatedSiblingOnlineRows(
            parent,
            snapshot.onlinePaymentRows,
            snapshot.accountEquivalenceMap
          );
          for (const sib of siblings) {
            if (seenRowIdx.has(sib.rowIndex)) continue;
            const sibStLow = (sib.status || '').toLowerCase();
            if (sibStLow.includes('rfp') || sibStLow.includes('liquidat')) {
              seenRowIdx.add(sib.rowIndex);
              allRows.push(sib);
            }
          }
        }
        return allRows;
      })()
    : [];

  const onlineRestores: OnlineCancelRestoreItem[] = linkedOpRows.map((op) => {
    if (isConsolidatedOnlinePaymentStatus(op.status)) {
      const target = parseConsolidatedTargetPeriod(op.status);
      const restoreStatus = target
        ? `Paid Online (Consolidated into ${target.month} ${target.year})`
        : 'Paid Online (Consolidated)';
      return {
        op,
        currentStatus: op.status || 'RFP Created (Consolidated)',
        restoreStatus,
        wasUnpaidOverride: false,
        source: 'fallback_paid',
      };
    }
    const keyBySoa = buildOnlinePriorStatusKey(group.rfpNo, op.soaId, op.accountNo);
    const keyByAcct = buildOnlinePriorStatusKey(group.rfpNo, '', op.accountNo);
    const recorded = store[keyBySoa]?.status || store[keyByAcct]?.status || '';
    const restoreStatus = recorded || 'Paid';
    return {
      op,
      currentStatus: op.status || 'RFP Created',
      restoreStatus,
      wasUnpaidOverride: Boolean(recorded && !isPaidOnlineStatus(recorded)),
      source: recorded ? 'recorded' : 'fallback_paid',
    };
  });

  // Detect Online Liquidation / promoted MIG-* PRF lines that have NO active Online_Payment row at all
  // (e.g., 2026 Cutover rfp_no_cv_or rows promoted into SOA + RFP_Request without an Online_Payment entry)
  const onlineRequeues: OnlineCancelRequeueItem[] = [];
  if (group.isOnlineLiquidation) {
    const existingActiveOpSoaIds = new Set<string>();
    const existingActiveOpHelpers = new Set<string>();
    for (const op of snapshot.onlinePaymentRows || []) {
      if (isMovedToChequeStatus(op.status)) continue;
      if (op.soaId?.trim()) existingActiveOpSoaIds.add(op.soaId.trim().toLowerCase());
      const hk = buildPrfHelperKey(op.month, op.year, op.accountNo).toLowerCase();
      if (hk) existingActiveOpHelpers.add(hk);
    }
    const soaById = new Map<string, SoaRecord>();
    for (const s of snapshot.soaAll || []) {
      if (s.soaId?.trim()) soaById.set(s.soaId.trim().toLowerCase(), s);
    }
    const migByHelper = new Map<string, MigratedBillRecord>();
    for (const m of snapshot.migratedAll || []) {
      const hk = buildPrfHelperKey(m.month, m.year, m.accountNo).toLowerCase();
      if (hk && !migByHelper.has(hk)) migByHelper.set(hk, m);
    }

    const seenRequeueKeys = new Set<string>();
    for (const r of group.rows) {
      const reqIdLow = (r.requestId || '').trim().toLowerCase();
      const hk = buildPrfHelperKey(r.month, r.year, r.accountNo).toLowerCase();
      if ((reqIdLow && existingActiveOpSoaIds.has(reqIdLow)) || (hk && existingActiveOpHelpers.has(hk))) {
        continue;
      }
      const dedupKey = reqIdLow || hk || `row-${r.rowIndex}`;
      if (seenRequeueKeys.has(dedupKey)) continue;
      seenRequeueKeys.add(dedupKey);

      const matchedSoa = reqIdLow ? soaById.get(reqIdLow) : undefined;
      const matchedMig = hk ? migByHelper.get(hk) : undefined;
      onlineRequeues.push({
        rfpRow: r,
        soa: matchedSoa,
        restoreStatus: 'Paid',
        paymentDate: r.paymentDate || matchedMig?.paymentDate || group.paymentDate || group.rfpDate || '',
      });
    }
  }

  const groupMap = new Map<
    string,
    { restoreStatus: string; count: number; wasUnpaidOverride: boolean }
  >();
  for (const item of onlineRestores) {
    const mapKey = `${item.restoreStatus.toLowerCase()}|${item.wasUnpaidOverride ? '1' : '0'}`;
    const existing = groupMap.get(mapKey);
    if (existing) {
      existing.count += 1;
    } else {
      groupMap.set(mapKey, {
        restoreStatus: item.restoreStatus,
        count: 1,
        wasUnpaidOverride: item.wasUnpaidOverride,
      });
    }
  }

  return {
    soaCount: group.rows.length,
    onlineRestores,
    onlineRequeues,
    groupedOnlineRestores: Array.from(groupMap.values()),
  };
}

/**
 * Exact duplicate rule: Account Number + Year + Month + Transaction Type
 */
export function buildDuplicateKey(
  accountNo: string,
  year: string,
  month: string,
  type: string
): string {
  const acc = normalizeAccountKey(accountNo);
  const yr = normalizeYearValue(year);
  const mo = normalizeMonthName(month).toLowerCase();
  const tp = normalizeTypeKey(type);
  if (!acc || !yr || !mo || !tp) return '';
  return `${acc}|${yr}|${mo}|${tp}`;
}

export function parseMoneyString(raw: string | undefined): string {
  if (isNotOnBillOrBlank(raw)) return '';
  let cleaned = (raw || '').replace(/[\u20B1$\u20AC,PHP\s]/gi, '').trim();
  if (!cleaned) return '';
  // Support accounting parentheses for negative credits/advances: (2,000.00) -> -2000.00
  const parenMatch = /^\((.+)\)$/.exec(cleaned);
  if (parenMatch) {
    cleaned = `-${parenMatch[1].replace(/^-/, '')}`;
  }
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return '';
  return (Math.abs(num) < 0.0005 ? 0 : num).toFixed(2);
}

export function parseMoneyNumber(raw: string | undefined): number | null {
  const str = parseMoneyString(raw);
  if (!str) return null;
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

export function formatPesoDisplay(raw: string | number | undefined): string {
  const num =
    typeof raw === 'number' ? (Number.isFinite(raw) ? raw : null) : parseMoneyNumber(raw);
  if (num === null) return '\u2014';
  const sign = num < -0.0005 ? '-' : '';
  return `${sign}\u20B1${Math.abs(num).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

/**
 * Classifies an SOA or billing entry into one of 6 billing treatments covering
 * standard bills, upfront Advance Payment deposits, partial advances, full advances,
 * overpayments (negative credit carryover), and complete zero bills.
 */
export function classifySoaBillingTreatment(params: {
  type?: string;
  arrear?: string;
  currentDue?: string;
  totalDue?: string;
  isCancelled?: boolean;
}): SoaBillingTreatmentInfo {
  const EPS = 0.005;
  const arrearNum = parseMoneyNumber(params.arrear) ?? 0;
  const currentParsed = parseMoneyNumber(params.currentDue);
  const totalParsed = parseMoneyNumber(params.totalDue);
  const currentNum = currentParsed ?? 0;
  const totalNum = totalParsed ?? currentNum;

  if (isAdvancePaymentType(params.type)) {
    const deposit = Math.max(0, totalNum);
    return {
      treatment: 'advance_deposit',
      label: 'Advance Payment Deposit',
      shortLabel: 'Advance Pay',
      requiresDisbursement: !params.isCancelled && deposit > EPS,
      currentCharge: currentNum,
      arrearAmount: arrearNum,
      netPayable: deposit,
      advanceDepositAmount: deposit,
      advanceApplied: 0,
      creditRemaining: 0,
    };
  }

  // Case C: Overpayment (bill < advance -> negative Total Due remaining credit)
  if (totalNum < -EPS) {
    const applied =
      currentNum > EPS
        ? currentNum
        : arrearNum < -EPS
        ? Math.max(0, Math.abs(arrearNum) - Math.abs(totalNum))
        : 0;
    return {
      treatment: 'overpayment_credit',
      label: 'Overpayment · Credit Carryover',
      shortLabel: 'Credit Carryover',
      requiresDisbursement: false,
      currentCharge: currentNum,
      arrearAmount: arrearNum,
      netPayable: totalNum,
      advanceDepositAmount: 0,
      advanceApplied: applied,
      creditRemaining: Math.abs(totalNum),
    };
  }

  // Cases B & D: Net Total Due is zero (either covered by advance or complete zero bill)
  if (Math.abs(totalNum) <= EPS && (totalParsed !== null || currentParsed !== null)) {
    if (currentNum > EPS || arrearNum < -EPS) {
      const applied = currentNum > EPS ? currentNum : Math.abs(arrearNum);
      return {
        treatment: 'full_advance',
        label: 'Full Advance · Settled (\u20B10 Net)',
        shortLabel: 'Settled via Advance',
        requiresDisbursement: false,
        currentCharge: currentNum,
        arrearAmount: arrearNum,
        netPayable: 0,
        advanceDepositAmount: 0,
        advanceApplied: applied,
        creditRemaining: 0,
      };
    }
    return {
      treatment: 'zero_bill',
      label: 'Complete Zero Bill (\u20B10)',
      shortLabel: 'Zero Bill',
      requiresDisbursement: false,
      currentCharge: 0,
      arrearAmount: 0,
      netPayable: 0,
      advanceDepositAmount: 0,
      advanceApplied: 0,
      creditRemaining: 0,
    };
  }

  // Case A: Partial Advance (bill > advance -> net Total Due > 0)
  if (
    totalNum > EPS &&
    (arrearNum < -EPS || (currentParsed !== null && currentNum > EPS && totalNum < currentNum - EPS))
  ) {
    const applied =
      arrearNum < -EPS ? Math.abs(arrearNum) : Math.max(0, currentNum - totalNum);
    return {
      treatment: 'partial_advance',
      label: 'Partial Advance Applied',
      shortLabel: 'Partial Adv.',
      requiresDisbursement: !params.isCancelled,
      currentCharge: currentNum,
      arrearAmount: arrearNum,
      netPayable: totalNum,
      advanceDepositAmount: 0,
      advanceApplied: applied,
      creditRemaining: 0,
    };
  }

  return {
    treatment: 'standard',
    label: 'Standard Bill',
    shortLabel: 'Standard',
    requiresDisbursement: !params.isCancelled && totalNum > EPS,
    currentCharge: currentNum,
    arrearAmount: arrearNum,
    netPayable: totalNum,
    advanceDepositAmount: 0,
    advanceApplied: 0,
    creditRemaining: 0,
  };
}

/**
 * Single source of truth for SOA Total Due math across Bills Intake, Paper Bill entry,
 * SOA Directory edit, and Arrears/Advances backfill:
 * - Positive arrears belong to a separate prior-month SOA and are EXCLUDED from Total Due.
 * - Negative arrears represent advance/overpayment credits and REDUCE Total Due.
 */
export function computeEffectiveSoaTotal(
  arrearInput: string | undefined,
  currentDueInput: string | undefined
): {
  arrear: number;
  current: number | null;
  effectiveArrear: number;
  expectedTotal: number | null;
  positiveArrearExcluded: boolean;
  hasNegativeCredit: boolean;
} {
  const arrear = parseMoneyNumber(arrearInput) ?? 0;
  const current = parseMoneyNumber(currentDueInput);
  const positiveArrearExcluded = arrear > 0.005;
  const hasNegativeCredit = arrear < -0.005;
  const effectiveArrear = hasNegativeCredit ? arrear : 0;
  const expectedTotal =
    current !== null ? Number((effectiveArrear + current).toFixed(2)) : null;
  return {
    arrear,
    current,
    effectiveArrear,
    expectedTotal,
    positiveArrearExcluded,
    hasNegativeCredit,
  };
}

export interface SoaMathCheckResult {
  expected: number;
  diff: number;
  positiveArrearExcluded: boolean;
  hasNegativeCredit: boolean;
}

export function computeSoaMathCheck(
  arrearInput: string | undefined,
  currentDueInput: string | undefined,
  totalDueInput: string | undefined,
  amountBeforeDueInput?: string | undefined
): SoaMathCheckResult | null {
  const calc = computeEffectiveSoaTotal(arrearInput, currentDueInput);
  const total = parseMoneyNumber(totalDueInput);
  if (calc.expectedTotal === null || total === null) return null;
  const diff = Math.abs(calc.expectedTotal - total);
  if (diff <= 0.05) return null;
  // Case 2 (Late Penalty / Surcharge, optionally combined with Early Discount):
  // Amount Before Due is on/below Current (- Credit) and Total Due is higher (after-due penalty)
  const beforeNum = parseMoneyNumber(amountBeforeDueInput);
  if (
    beforeNum !== null &&
    beforeNum > 0.005 &&
    beforeNum <= calc.expectedTotal + 0.05 &&
    total > calc.expectedTotal + 0.05
  ) {
    return null;
  }
  return {
    expected: calc.expectedTotal,
    diff,
    positiveArrearExcluded: calc.positiveArrearExcluded,
    hasNegativeCredit: calc.hasNegativeCredit,
  };
}

export interface BeforeAfterDueClassification {
  mode: 'early_discount' | 'after_due_penalty' | 'standard';
  diffAmount: number;
  percentDiff: number | null;
  label: string;
}

/**
 * Classifies whether a bill's Before-Due vs Total-Due difference is:
 *  - Case 1 ('early_discount'): Pay on/before due gets a discount (Amount Before Due < Current, Total Due = Current)
 *  - Case 2 ('after_due_penalty'): Pay after due adds penalty/surcharge (Amount Before Due = Current, Total Due > Current)
 */
export function classifyBeforeAfterDueMode(params: {
  currentDue?: string;
  arrear?: string;
  amountBeforeDue?: string;
  totalDue?: string;
}): BeforeAfterDueClassification {
  const EPS = 0.05;
  const calc = computeEffectiveSoaTotal(params.arrear, params.currentDue);
  const beforeNum = parseMoneyNumber(params.amountBeforeDue);
  const totalNum = parseMoneyNumber(params.totalDue);
  if (
    beforeNum === null ||
    totalNum === null ||
    beforeNum <= 0.005 ||
    totalNum <= 0.005 ||
    totalNum <= beforeNum + 0.005
  ) {
    return { mode: 'standard', diffAmount: 0, percentDiff: null, label: '' };
  }
  const diffAmount = Number((totalNum - beforeNum).toFixed(2));
  const percentDiff =
    beforeNum > 0.005 ? Number(((diffAmount / beforeNum) * 100).toFixed(2)) : null;

  if (calc.expectedTotal !== null && Math.abs(calc.expectedTotal - totalNum) <= EPS && beforeNum < calc.expectedTotal - EPS) {
    return {
      mode: 'early_discount',
      diffAmount,
      percentDiff,
      label: `Early-Pay Discount (-₱${diffAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} on/before due)`,
    };
  }
  if (calc.expectedTotal !== null && Math.abs(calc.expectedTotal - beforeNum) <= EPS && totalNum > beforeNum + EPS) {
    return {
      mode: 'after_due_penalty',
      diffAmount,
      percentDiff,
      label: `After-Due Penalty / Surcharge (+₱${diffAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${percentDiff !== null ? ` · +${percentDiff}%` : ''} after due)`,
    };
  }
  return {
    mode: 'after_due_penalty',
    diffAmount,
    percentDiff,
    label: `Before/After Due Diff (₱${diffAmount.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`,
  };
}

export interface PriorMonthStatusEntry {
  year: string;
  month: string;
  state: 'paid_or_inflight' | 'unpaid_soa' | 'missing';
  statusLabel: string;
  amount: string;
  dateLabel: string;
  soaId?: string;
}

export interface PriorMonthArrearInspection {
  priorMonths: PriorMonthStatusEntry[];
  immediatePrev: PriorMonthStatusEntry | null;
  recommendation: 'late_payment_cutoff' | 'prior_encoded_unpaid' | 'prior_missing' | 'none';
  summary: string;
}

export function getPreviousBillingPeriod(yearStr: string, monthStr: string, stepsBack = 1): { year: string; month: string } | null {
  const y = Number(normalizeYearValue(yearStr));
  const normMonth = normalizeMonthName(monthStr);
  const mIdx = SOA_MONTH_OPTIONS.findIndex((m) => m.toLowerCase() === normMonth.toLowerCase());
  if (!Number.isFinite(y) || y < 2000 || mIdx < 0) return null;
  const totalMonths = y * 12 + mIdx - stepsBack;
  if (totalMonths < 0) return null;
  const targetYear = Math.floor(totalMonths / 12);
  const targetMonthIdx = ((totalMonths % 12) + 12) % 12;
  return { year: String(targetYear), month: SOA_MONTH_OPTIONS[targetMonthIdx] };
}

/**
 * Checks an account's prior 1-3 billing months across SOA, Online_Payment, RFP_Request,
 * and Migrated_Bills_2026 to distinguish Late-Payment Cutoff vs Encoded Unpaid vs Missing Prior Month.
 */
export function inspectAccountPriorMonths(
  snapshot: BillingWorkspaceSnapshot | null,
  params: {
    accountNo: string;
    year: string;
    month: string;
  }
): PriorMonthArrearInspection {
  if (!snapshot || !params.accountNo.trim() || !params.year.trim() || !params.month.trim()) {
    return { priorMonths: [], immediatePrev: null, recommendation: 'none', summary: '' };
  }

  const normAcct = normalizeAccountKey(params.accountNo);
  const eqKeys = new Set<string>([normAcct]);
  const linked = snapshot.accountEquivalenceMap?.get(normAcct);
  if (linked) {
    for (const k of linked) eqKeys.add(normalizeAccountKey(k));
  }

  const matchesAccount = (raw: string | undefined) => {
    const k = normalizeAccountKey(raw || '');
    return Boolean(k && eqKeys.has(k));
  };

  const priorMonths: PriorMonthStatusEntry[] = [];
  for (let back = 1; back <= 3; back++) {
    const period = getPreviousBillingPeriod(params.year, params.month, back);
    if (!period) continue;
    const pYear = period.year;
    const pMonthLower = period.month.toLowerCase();

    // 1. Check active SOA rows for this account + period (Bills)
    const matchedSoa = (snapshot.soaAll || []).find(
      (s) =>
        !s.isCancelled &&
        matchesAccount(s.accountNo) &&
        normalizeYearValue(s.year) === pYear &&
        normalizeMonthName(s.month).toLowerCase() === pMonthLower &&
        !isNonBillConnectedSoaType(s.type)
    );

    if (matchedSoa) {
      const matchedOp = (snapshot.onlinePaymentRows || []).find(
        (op) =>
          !isMovedToChequeStatus(op.status) &&
          ((matchedSoa.soaId && op.soaId.trim().toLowerCase() === matchedSoa.soaId.trim().toLowerCase()) ||
            (matchesAccount(op.accountNo) &&
              normalizeYearValue(op.year) === pYear &&
              normalizeMonthName(op.month).toLowerCase() === pMonthLower))
      );
      const isPaidOrInFlight =
        matchedSoa.hasRfp ||
        matchedSoa.lifecycleStatus === 'Paid' ||
        matchedSoa.lifecycleStatus === 'Paid & Liquidated' ||
        matchedSoa.lifecycleStatus === 'Cheque Released' ||
        matchedSoa.lifecycleStatus === 'RFP Processing' ||
        matchedSoa.lifecycleStatus === 'Paid Online (For Liquidation)' ||
        matchedSoa.lifecycleStatus === 'Settled via Advance' ||
        matchedSoa.lifecycleStatus === 'Zero Bill' ||
        Boolean(matchedOp && isOnlinePaymentRecordPaidOrConsolidated(matchedOp));

      const dateLabel =
        matchedOp?.paymentDate ||
        matchedSoa.dueDate ||
        matchedSoa.dateSubmitted ||
        '';

      priorMonths.push({
        year: pYear,
        month: period.month,
        state: isPaidOrInFlight ? 'paid_or_inflight' : 'unpaid_soa',
        statusLabel:
          matchedOp && isConsolidatedOnlinePaymentStatus(matchedOp.status) && !matchedSoa.hasRfp
            ? 'Paid Online (Consolidated)'
            : matchedOp && isOnlinePaymentRecordPaid(matchedOp) && !matchedSoa.hasRfp
            ? 'Paid Online'
            : matchedSoa.lifecycleStatus,
        amount: matchedOp?.actualAmountPaid || matchedSoa.totalDue || matchedSoa.currentDue || '',
        dateLabel,
        soaId: matchedSoa.soaId,
      });
      continue;
    }

    // 2. Check active RFP_Request directly (in case SOA was migrated/archived)
    const matchedRfp = (snapshot.rfpAll || []).find(
      (r) =>
        !r.isCancelled &&
        matchesAccount(r.accountNo) &&
        normalizeYearValue(r.year) === pYear &&
        normalizeMonthName(r.month).toLowerCase() === pMonthLower &&
        !isNonBillConnectedSoaType(r.transactionType)
    );
    if (matchedRfp) {
      priorMonths.push({
        year: pYear,
        month: period.month,
        state: 'paid_or_inflight',
        statusLabel: matchedRfp.cvNumber ? `CV ${matchedRfp.cvNumber}` : `RFP ${matchedRfp.rfpNo}`,
        amount: matchedRfp.rfpAmount || '',
        dateLabel: matchedRfp.paymentDate || matchedRfp.cvDate || matchedRfp.rfpDate || '',
        soaId: matchedRfp.requestId,
      });
      continue;
    }

    // 3. Check Migrated_Bills_2026
    const matchedMig = (snapshot.migratedAll || []).find(
      (m) =>
        !m.isCancelled &&
        matchesAccount(m.accountNo) &&
        normalizeYearValue(m.year) === pYear &&
        normalizeMonthName(m.month).toLowerCase() === pMonthLower &&
        !isNonBillConnectedSoaType(m.type)
    );
    if (matchedMig) {
      const migPaidOrRfp = Boolean(matchedMig.rfpNo || matchedMig.cvNo || matchedMig.paymentDate);
      priorMonths.push({
        year: pYear,
        month: period.month,
        state: migPaidOrRfp ? 'paid_or_inflight' : 'unpaid_soa',
        statusLabel: matchedMig.paymentDate
          ? 'Paid (Migrated)'
          : matchedMig.rfpNo
          ? `RFP ${matchedMig.rfpNo} (Migrated)`
          : 'Migrated (Unpaid)',
        amount: matchedMig.rfpAmount || '',
        dateLabel: matchedMig.paymentDate || matchedMig.cvDate || matchedMig.rfpDate || '',
      });
      continue;
    }

    priorMonths.push({
      year: pYear,
      month: period.month,
      state: 'missing',
      statusLabel: 'Not Encoded',
      amount: '',
      dateLabel: '',
    });
  }

  const immediatePrev = priorMonths[0] || null;
  if (!immediatePrev) {
    return { priorMonths, immediatePrev: null, recommendation: 'none', summary: '' };
  }
  if (immediatePrev.state === 'paid_or_inflight') {
    return {
      priorMonths,
      immediatePrev,
      recommendation: 'late_payment_cutoff',
      summary: `${immediatePrev.month} ${immediatePrev.year} (${formatPesoDisplay(immediatePrev.amount)}) is already ${immediatePrev.statusLabel}${immediatePrev.dateLabel ? ` (${immediatePrev.dateLabel})` : ''} — late-payment cutoff arrear on PDF. Safe to pay current month only.`,
    };
  }
  if (immediatePrev.state === 'unpaid_soa') {
    return {
      priorMonths,
      immediatePrev,
      recommendation: 'prior_encoded_unpaid',
      summary: `${immediatePrev.month} ${immediatePrev.year} (${formatPesoDisplay(immediatePrev.amount)}) is already encoded (${immediatePrev.statusLabel}). Queue both months to Online Payment so Online Desk consolidates the full total.`,
    };
  }
  return {
    priorMonths,
    immediatePrev,
    recommendation: 'prior_missing',
    summary: `${immediatePrev.month} ${immediatePrev.year} is NOT encoded yet. Encode it on ${immediatePrev.month} ${immediatePrev.year} below so Online Payment pays the full combined total instead of underpaying.`,
  };
}

export function formatSoaTreatmentSummary(info: SoaBillingTreatmentInfo): string {
  switch (info.treatment) {
    case 'advance_deposit':
      return `Advance payment deposit of ${formatPesoDisplay(info.advanceDepositAmount)} flows through Online/RFP and adds to this account's running advance credit pool.`;
    case 'partial_advance':
      return `Prior credit of ${formatPesoDisplay(info.advanceApplied)} offsets Current Due; remaining net payable of ${formatPesoDisplay(info.netPayable)} proceeds normally to Online Payment / RFP.`;
    case 'full_advance':
      return `Current bill of ${formatPesoDisplay(info.currentCharge)} is fully covered by advance credit (${formatPesoDisplay(info.advanceApplied)}). Automatically generates a unique -ADV RFP, -ADV CV, and ADVANCE OR in CV_OR using the Due Date and tags as Paid.`;
    case 'overpayment_credit':
      return `Advance credit exceeds current bill, leaving ${formatPesoDisplay(info.creditRemaining)} credit carryover for future SOAs. Automatically generates a unique -ADV RFP, -ADV CV, and ADVANCE OR in CV_OR using the Due Date and tags as Paid.`;
    case 'zero_bill':
      return 'Zero current charge and zero net balance. Auto-closes at SOA as Zero Bill (skips Online Payment / RFP) while preserving duplicate checks and ledger month history.';
    default:
      return '';
  }
}

/**
 * Returns true when an SOA is fully settled by a prior advance/credit balance
 * (`full_advance` or `overpayment_credit`) and should automatically flow through
 * RFP (`-ADV`), CV (`-ADV`), and CV_OR (`ADVANCE`) using the bill Due Date.
 */
export function isAutoAdvanceBillingTreatment(
  treatment: SoaBillingTreatment | undefined
): boolean {
  return treatment === 'full_advance' || treatment === 'overpayment_credit';
}

export interface BeforeAfterDueInfo {
  hasBothAmounts: boolean;
  hasPositiveDiff: boolean;
  hasAnyDiff: boolean;
  amountBeforeDue: number | null;
  amountAfterDue: number | null;
  difference: number;
  percentDiff: number | null;
  dueDateIso: string;
  referenceDateIso: string;
  isPastDue: boolean;
  recommendedBasis: 'before_due' | 'after_due' | 'standard';
  recommendedAmount: number | null;
  recommendedAmountStr: string;
}

/**
 * Automates the comparison and difference calculation between `Amount Before Due`
 * (regular/early-payment amount) and `Total Due` (Amount After Due / with penalty),
 * resolving the recommended payable amount based on `referenceDate` vs `dueDate`.
 */
export function computeBeforeAfterDueInfo(params: {
  amountBeforeDue?: string;
  totalDue?: string;
  dueDate?: string;
  referenceDate?: string;
}): BeforeAfterDueInfo {
  const EPS = 0.005;
  const beforeNum = parseMoneyNumber(params.amountBeforeDue);
  const afterNum = parseMoneyNumber(params.totalDue);
  const dueDateIso = parseSheetDateToIso(params.dueDate || '');
  const referenceDateIso = parseSheetDateToIso(params.referenceDate || '') || todayIsoDate();
  const isPastDue = Boolean(dueDateIso && referenceDateIso > dueDateIso);

  const hasBothAmounts =
    beforeNum !== null && beforeNum > EPS && afterNum !== null && afterNum > EPS;
  const difference = hasBothAmounts ? Number((afterNum - beforeNum).toFixed(2)) : 0;
  const hasPositiveDiff = hasBothAmounts && difference > EPS;
  const hasAnyDiff = hasBothAmounts && Math.abs(difference) > EPS;
  const percentDiff =
    hasBothAmounts && beforeNum > EPS ? Number(((difference / beforeNum) * 100).toFixed(2)) : null;

  let recommendedBasis: 'before_due' | 'after_due' | 'standard' = 'standard';
  let recommendedAmount: number | null = afterNum;

  if (hasPositiveDiff) {
    if (isPastDue) {
      recommendedBasis = 'after_due';
      recommendedAmount = afterNum;
    } else {
      recommendedBasis = 'before_due';
      recommendedAmount = beforeNum;
    }
  }

  return {
    hasBothAmounts,
    hasPositiveDiff,
    hasAnyDiff,
    amountBeforeDue: beforeNum,
    amountAfterDue: afterNum,
    difference,
    percentDiff,
    dueDateIso,
    referenceDateIso,
    isPastDue,
    recommendedBasis,
    recommendedAmount,
    recommendedAmountStr: recommendedAmount !== null ? recommendedAmount.toFixed(2) : '',
  };
}

function resolveUnlinkedSoaLifecycleStatus(
  isCancelled: boolean,
  treatmentInfo: SoaBillingTreatmentInfo
): SoaLifecycleStatus {
  if (isCancelled) return 'Cancelled';
  if (!treatmentInfo.requiresDisbursement) {
    if (treatmentInfo.treatment === 'full_advance') return 'Settled via Advance';
    if (treatmentInfo.treatment === 'overpayment_credit') return 'Credit Carryover';
    if (treatmentInfo.treatment === 'zero_bill') return 'Zero Bill';
  }
  return 'No RFP';
}

/**
 * Converts Google Sheets display dates (M/D/YYYY, YYYY-MM-DD, "12 Oct 2026", etc.) to YYYY-MM-DD.
 */
export function parseSheetDateToIso(raw: string | undefined): string {
  if (isNotOnBillOrBlank(raw)) return '';
  const s = (raw || '').trim();

  // Already YYYY-MM-DD
  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (isoMatch) {
    const y = isoMatch[1];
    const m = isoMatch[2].padStart(2, '0');
    const d = isoMatch[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  // M/D/YYYY or MM/DD/YYYY (standard Google Sheets US format)
  const slashMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/.exec(s);
  if (slashMatch) {
    let m = Number(slashMatch[1]);
    let d = Number(slashMatch[2]);
    let y = Number(slashMatch[3]);
    if (y < 100) y += 2000;
    // Handle accidental DD/MM when first segment > 12
    if (m > 12 && d <= 12) {
      const tmp = m;
      m = d;
      d = tmp;
    }
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }

  // Fallback JS Date parser for "12 Oct 2026" / "Nov 25, 2026"
  const parsed = new Date(s);
  if (!Number.isNaN(parsed.getTime()) && parsed.getFullYear() >= 2000 && parsed.getFullYear() <= 2099) {
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  return '';
}

/**
 * Formats YYYY-MM-DD cleanly for Google Sheets (M/D/YYYY) to match existing workbook date formatting.
 */
export function formatIsoDateForSheet(isoOrRaw: string): string {
  const s = (isoOrRaw || '').trim();
  if (!s) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!match) return s;
  return `${Number(match[2])}/${Number(match[3])}/${match[1]}`;
}

export function inferPeriodFromForProcess(
  requestId: string,
  cycleToIso: string,
  dueDateIso: string,
  cycleFromIso: string
): { year: string; month: string } {
  const preferredDate = cycleToIso || dueDateIso || cycleFromIso;
  if (preferredDate) {
    const m = /^(\d{4})-(\d{2})-/.exec(preferredDate);
    if (m) {
      const monthIndex = Number(m[2]) - 1;
      if (monthIndex >= 0 && monthIndex < 12) {
        return { year: m[1], month: SOA_MONTH_OPTIONS[monthIndex] };
      }
    }
  }

  // Fallback: extract YYYYMMDD from Request ID (e.g., REQ-20261207-2087)
  const reqMatch = /(\d{4})(\d{2})\d{2}/.exec(requestId || '');
  if (reqMatch) {
    const monthIndex = Number(reqMatch[2]) - 1;
    if (monthIndex >= 0 && monthIndex < 12) {
      return { year: reqMatch[1], month: SOA_MONTH_OPTIONS[monthIndex] };
    }
  }

  const now = new Date();
  return {
    year: String(now.getFullYear()),
    month: SOA_MONTH_OPTIONS[now.getMonth()],
  };
}

export function generateManualSoaId(existingSoaIds: Set<string>, year: string, month: string): string {
  const yr = normalizeYearValue(year) || String(new Date().getFullYear());
  const moIdx = SOA_MONTH_OPTIONS.findIndex(
    (m) => m.toLowerCase() === normalizeMonthName(month).toLowerCase()
  );
  const moNum = String(moIdx >= 0 ? moIdx + 1 : new Date().getMonth() + 1).padStart(2, '0');
  const prefix = `SOA-${yr}${moNum}-`;

  for (let attempt = 0; attempt < 25; attempt++) {
    const rand = String(Math.floor(1000 + Math.random() * 9000));
    const candidate = `${prefix}${rand}`;
    if (!existingSoaIds.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${prefix}${Date.now().toString().slice(-4)}`;
}

/* ======================= TRANSPORT LAYER ======================= */

const legacyMultiWriteUrls = new Set<string>();

/**
 * Validates external URLs from spreadsheet cells so only http:// or https:// links can be opened.
 */
export function sanitizeExternalUrl(raw: string | undefined): string {
  const url = (raw || '').trim();
  return /^https?:\/\//i.test(url) ? url : '';
}

export async function appsScriptPost<T>(
  appsScriptUrl: string,
  payload: Record<string, unknown>,
  timeoutMs = 30000
): Promise<T> {
  const trimmed = appsScriptUrl.trim();
  if (!trimmed || !/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(trimmed)) {
    throw new Error(
      'A valid deployed Google Apps Script URL is required to access Utility Bill V2027.'
    );
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(trimmed, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error(
        `Apps Script sync timed out after ${Math.round(timeoutMs / 1000)} seconds. Republish Code.gs v2.6.3 (Manage deployments -> New version) for faster reads, batched writes, and migration support.`
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
  }

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Operational billing bridge request failed (HTTP ${response.status}).`);
  }

  let parsed: { ok?: boolean; error?: string; data?: T };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Unexpected response from Apps Script bridge. Verify deployment settings.');
  }

  if (!parsed.ok) {
    throw new Error(parsed.error || 'Apps Script returned an operational billing error.');
  }

  return parsed.data as T;
}

/* ======================= HEADER MATCHING HELPERS ======================= */

function normalizeHeader(h: string): string {
  return (h || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function buildHeaderIndex(headers: string[]): Map<string, number> {
  const map = new Map<string, number>();
  headers.forEach((h, idx) => {
    const norm = normalizeHeader(h);
    if (norm && !map.has(norm)) {
      map.set(norm, idx);
    }
  });
  return map;
}

function getCellByAliases(
  row: RawSheetRow,
  headerIndex: Map<string, number>,
  aliases: string[],
  preferLink = false
): string {
  for (const alias of aliases) {
    const idx = headerIndex.get(normalizeHeader(alias));
    if (idx !== undefined) {
      if (preferLink && row.links && row.links[String(idx)]) {
        return row.links[String(idx)];
      }
      const val = (row.values[idx] || '').trim();
      if (val) return val;
      if (row.links && row.links[String(idx)]) {
        return row.links[String(idx)];
      }
    }
  }
  return '';
}

function getCellByAliasesOrIndex(
  row: RawSheetRow,
  headerIndex: Map<string, number>,
  aliases: string[],
  fallbackIndex: number,
  preferLink = false
): string {
  for (const alias of aliases) {
    const idx = headerIndex.get(normalizeHeader(alias));
    if (idx !== undefined) {
      if (preferLink && row.links && row.links[String(idx)]) {
        return row.links[String(idx)];
      }
      const val = (row.values[idx] || '').trim();
      if (val) return val;
      if (row.links && row.links[String(idx)]) {
        return row.links[String(idx)];
      }
      return '';
    }
  }
  if (preferLink && row.links && row.links[String(fallbackIndex)]) {
    return row.links[String(fallbackIndex)];
  }
  return (row.values[fallbackIndex] || '').trim();
}

function addDuplicateToIndex(
  index: Map<string, DuplicateMatch[]>,
  key: string,
  match: DuplicateMatch
): void {
  if (!key) return;
  const existing = index.get(key);
  if (existing) {
    existing.push(match);
  } else {
    index.set(key, [match]);
  }
}

/* ======================= SNAPSHOT CACHE & BUILDER ======================= */

const SNAPSHOT_CACHE_TTL_MS = 45_000;

let cachedSnapshotKey: string | null = null;
let cachedSnapshotValue: BillingWorkspaceSnapshot | null = null;
let cachedSnapshotAt = 0;
let inflightSnapshotKey: string | null = null;
let inflightSnapshotPromise: Promise<BillingWorkspaceSnapshot> | null = null;

function buildSnapshotCacheKey(dbConfig: DatabaseConfig, spreadsheetId: string): string {
  return `${dbConfig.mode}|${dbConfig.appsScriptUrl || ''}|${spreadsheetId}`;
}

export function getCachedBillingSnapshot(
  dbConfig: DatabaseConfig,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot | null {
  const key = buildSnapshotCacheKey(dbConfig, spreadsheetId);
  if (cachedSnapshotKey === key && cachedSnapshotValue) {
    return cachedSnapshotValue;
  }
  return null;
}

function storeBillingSnapshotCache(
  dbConfig: DatabaseConfig,
  spreadsheetId: string,
  snapshot: BillingWorkspaceSnapshot
): BillingWorkspaceSnapshot {
  cachedSnapshotKey = buildSnapshotCacheKey(dbConfig, spreadsheetId);
  cachedSnapshotValue = snapshot;
  cachedSnapshotAt = Date.now();
  emitBillingSnapshotUpdate(snapshot);
  return snapshot;
}

export function invalidateBillingSnapshotCache(): void {
  cachedSnapshotKey = null;
  cachedSnapshotValue = null;
  cachedSnapshotAt = 0;
}

function compareTextAscHelper(a: string, b: string): number {
  const normA = (a || '').trim();
  const normB = (b || '').trim();
  if (!normA && !normB) return 0;
  if (!normA) return 1;
  if (!normB) return -1;
  return normA.localeCompare(normB, undefined, { numeric: true, sensitivity: 'base' });
}

function sortByPayeeThenDeveloper(
  a: { payee: string; developer: string; accountNo: string },
  b: { payee: string; developer: string; accountNo: string }
): number {
  return (
    compareTextAscHelper(a.payee, b.payee) ||
    compareTextAscHelper(a.developer, b.developer) ||
    compareTextAscHelper(a.accountNo, b.accountNo)
  );
}

const CORE_LIVE_TABS = [
  OPERATIONAL_BILLING_TABS.FOR_PROCESS,
  OPERATIONAL_BILLING_TABS.SOA,
  OPERATIONAL_BILLING_TABS.RFP_REQUEST,
  OPERATIONAL_BILLING_TABS.CV_OR,
  OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
  OPERATIONAL_BILLING_TABS.ONLINE_REPLENISHMENT,
] as const;

const SESSION_LOOKUP_TABS = [
  OPERATIONAL_BILLING_TABS.IR_SITE_SUB,
  OPERATIONAL_BILLING_TABS.LUT_ACCNTS,
  OPERATIONAL_BILLING_TABS.LUT_ACCNT_USAGE,
  OPERATIONAL_BILLING_TABS.LUT_ACCNT_STATUS,
  OPERATIONAL_BILLING_TABS.LUT_BILLERS,
  OPERATIONAL_BILLING_TABS.LUT_SITES,
  OPERATIONAL_BILLING_TABS.LUT_DROPDOWN,
  OPERATIONAL_BILLING_TABS.SPECIAL_RULES,
] as const;

let sessionTabsCacheKey: string | null = null;
let sessionLookupTabsCache: Record<string, RawOperationalTabData> = {};
let sessionMigratedTabCache: RawOperationalTabData | null = null;
let lastCoreTabsCache: Record<string, RawOperationalTabData> = {};
let inflightMigratedBgKey: string | null = null;

export function invalidateMigratedSessionCache(): void {
  sessionMigratedTabCache = null;
}

export function invalidateLookupSessionCache(): void {
  sessionLookupTabsCache = {};
}

export function invalidateAllSessionTabCaches(): void {
  sessionTabsCacheKey = null;
  sessionLookupTabsCache = {};
  sessionMigratedTabCache = null;
  lastCoreTabsCache = {};
}

function hydrateMigratedBillsInBackground(
  dbConfig: DatabaseConfig,
  spreadsheetId: string,
  cacheKey: string
): void {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) return;
  if (sessionMigratedTabCache && sessionTabsCacheKey === cacheKey) return;
  if (inflightMigratedBgKey === cacheKey) return;

  inflightMigratedBgKey = cacheKey;
  void appsScriptPost<Record<string, RawOperationalTabData>>(dbConfig.appsScriptUrl, {
    action: 'opsReadMultiple',
    spreadsheetId,
    sheetNames: [OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2026],
    bypassCache: false,
    linkSheets: [],
  })
    .then((res) => {
      const migTab = res?.[OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2026];
      if (!migTab) return;
      if (sessionTabsCacheKey === cacheKey) {
        sessionMigratedTabCache = migTab;
        const mergedTabs: Record<string, RawOperationalTabData> = {
          ...lastCoreTabsCache,
          ...sessionLookupTabsCache,
          [OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2026]: migTab,
        };
        if (Object.keys(lastCoreTabsCache).length > 0) {
          const rebuilt = buildBillingSnapshotFromTabs(mergedTabs);
          storeBillingSnapshotCache(dbConfig, spreadsheetId, rebuilt);
        }
      }
    })
    .catch(() => {
      // Background hydration failure is non-fatal; next full refresh will retry
    })
    .finally(() => {
      if (inflightMigratedBgKey === cacheKey) {
        inflightMigratedBgKey = null;
      }
    });
}

async function readAllOperationalTabs(
  dbConfig: DatabaseConfig,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  options?: { bypassCache?: boolean; refreshScope?: 'core' | 'full' }
): Promise<Record<string, RawOperationalTabData>> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Operational billing database requires Apps Script Bridge mode.');
  }

  const bypassCache = Boolean(options?.bypassCache);
  const refreshScope = options?.refreshScope || 'core';
  const sessKey = `${dbConfig.appsScriptUrl || ''}|${spreadsheetId}`;

  if (sessionTabsCacheKey !== sessKey || refreshScope === 'full') {
    sessionTabsCacheKey = sessKey;
    sessionLookupTabsCache = {};
    sessionMigratedTabCache = null;
  }

  const hasAllLookupsCached = SESSION_LOOKUP_TABS.every((t) => Boolean(sessionLookupTabsCache[t]));
  const hasMigratedCached = sessionMigratedTabCache !== null;

  // Determine exact subset of tabs to request:
  //  - Full refresh: all 14 tabs
  //  - Core refresh with lookups cached (R1 + W1): ONLY the 6 core live tabs (~171 KB / ~4.5s!)
  //  - Initial cold load (R2): 6 core + 7 lookups (13 tabs = ~721 KB / ~6.1s), then Migrated_Bills_2026 in background!
  const sheetNames: string[] = [...CORE_LIVE_TABS];
  if (!hasAllLookupsCached || refreshScope === 'full') {
    for (const t of SESSION_LOOKUP_TABS) sheetNames.push(t);
  }
  if (refreshScope === 'full') {
    sheetNames.push(OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2026);
  }

  const tabs = await appsScriptPost<Record<string, RawOperationalTabData>>(dbConfig.appsScriptUrl, {
    action: 'opsReadMultiple',
    spreadsheetId,
    sheetNames,
    bypassCache,
    linkSheets: [
      OPERATIONAL_BILLING_TABS.FOR_PROCESS,
      OPERATIONAL_BILLING_TABS.SOA,
    ],
  });

  // Update session caches
  for (const t of CORE_LIVE_TABS) {
    if (tabs[t]) lastCoreTabsCache[t] = tabs[t];
  }
  for (const t of SESSION_LOOKUP_TABS) {
    if (tabs[t]) {
      sessionLookupTabsCache[t] = tabs[t];
    } else if (sessionLookupTabsCache[t]) {
      tabs[t] = sessionLookupTabsCache[t];
    }
  }

  if (tabs[OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2026]) {
    sessionMigratedTabCache = tabs[OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2026];
  } else if (hasMigratedCached && sessionMigratedTabCache) {
    tabs[OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2026] = sessionMigratedTabCache;
  } else {
    // Phase B (R2): Hydrate Migrated_Bills_2026 (2.14 MB) silently in background so initial UI is 2.5x faster!
    hydrateMigratedBillsInBackground(dbConfig, spreadsheetId, sessKey);
  }

  return tabs;
}

export async function fetchBillingWorkspaceSnapshot(
  dbConfig: DatabaseConfig,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  options?: { forceRefresh?: boolean; refreshScope?: 'core' | 'full' }
): Promise<BillingWorkspaceSnapshot> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const refreshScope = options?.refreshScope || 'core';
  const cacheKey = buildSnapshotCacheKey(dbConfig, spreadsheetId);

  if (
    !forceRefresh &&
    refreshScope !== 'full' &&
    cachedSnapshotKey === cacheKey &&
    cachedSnapshotValue &&
    Date.now() - cachedSnapshotAt < SNAPSHOT_CACHE_TTL_MS
  ) {
    return cachedSnapshotValue;
  }

  if (!forceRefresh && refreshScope !== 'full' && inflightSnapshotKey === cacheKey && inflightSnapshotPromise) {
    return inflightSnapshotPromise;
  }

  const runFetch = async (): Promise<BillingWorkspaceSnapshot> => {
    const tabs = await readAllOperationalTabs(dbConfig, spreadsheetId, {
      bypassCache: forceRefresh,
      refreshScope,
    });
    const built = buildBillingSnapshotFromTabs(tabs);
    return storeBillingSnapshotCache(dbConfig, spreadsheetId, built);
  };

  const promise = runFetch().finally(() => {
    if (inflightSnapshotPromise === promise) {
      inflightSnapshotKey = null;
      inflightSnapshotPromise = null;
    }
  });

  inflightSnapshotKey = cacheKey;
  inflightSnapshotPromise = promise;
  return promise;
}

function buildBillingSnapshotFromTabs(
  tabs: Record<string, RawOperationalTabData>
): BillingWorkspaceSnapshot {

  const forProcessTab = tabs[OPERATIONAL_BILLING_TABS.FOR_PROCESS];
  const soaTab = tabs[OPERATIONAL_BILLING_TABS.SOA];
  const rfpTab = tabs[OPERATIONAL_BILLING_TABS.RFP_REQUEST];
  const cvOrTab = tabs[OPERATIONAL_BILLING_TABS.CV_OR];
  const migratedTab = tabs[OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2026];
  const onlinePaymentTab = tabs[OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT];
  const onlineReplenishmentTab = tabs[OPERATIONAL_BILLING_TABS.ONLINE_REPLENISHMENT];
  const irSiteSubTab = tabs[OPERATIONAL_BILLING_TABS.IR_SITE_SUB];
  const lutAccntsTab = tabs[OPERATIONAL_BILLING_TABS.LUT_ACCNTS];
  const lutAccntUsageTab = tabs[OPERATIONAL_BILLING_TABS.LUT_ACCNT_USAGE];
  const lutAccntStatusTab = tabs[OPERATIONAL_BILLING_TABS.LUT_ACCNT_STATUS];
  const lutBillersTab = tabs[OPERATIONAL_BILLING_TABS.LUT_BILLERS];
  const lutSitesTab = tabs[OPERATIONAL_BILLING_TABS.LUT_SITES];
  const lutDropdownTab = tabs[OPERATIONAL_BILLING_TABS.LUT_DROPDOWN];

  // 1. Parse LUT_Sites (Col A = SiteCode, Col B = SiteName, Col C = Developer)
  const siteDeveloperMap = new Map<string, string>();
  const siteLookups: SiteLookupEntry[] = [];
  if (lutSitesTab && lutSitesTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(lutSitesTab.headers);
    for (const row of lutSitesTab.rows) {
      const site =
        getCellByAliases(row, hIdx, ['SiteCode', 'Site Code', 'Site', 'Code']) ||
        (row.values[0] || '').trim();
      const siteName =
        getCellByAliases(row, hIdx, ['SiteName', 'Site Name', 'Project Name']) ||
        (row.values[1] || '').trim();
      const dev =
        getCellByAliases(row, hIdx, ['Developer', 'Company', 'Entity']) ||
        (row.values[2] || '').trim() ||
        (row.values[1] || '').trim();
      if (site) {
        siteLookups.push({ siteCode: site, siteName, developer: dev });
      }
      if (site && dev) {
        siteDeveloperMap.set(site.toLowerCase(), dev);
      }
    }
  }

  // 2. Parse LUT_Dropdown:
  //    - Column A (index 0): Authoritative SOA Transaction Types list (includes "Cancel")
  //    - Columns H:I (index 7 -> 8): Biller -> Suggested Pay Type lookup
  const colATypes: string[] = [];
  const seenTypes = new Set<string>();
  const pushType = (raw: string) => {
    const val = (raw || '').trim();
    if (!val || /^column_[a-z]+$/i.test(val)) return;
    const low = val.toLowerCase();
    if (isCancelledSoaType(val) || seenTypes.has(low)) return;
    seenTypes.add(low);
    colATypes.push(val);
  };

  const recommendedPayMethodMap: Record<string, string> = {};
  const payMethodLookups: PayMethodLookupEntry[] = [];
  const seenPayeeLookups = new Set<string>();
  const pushPayMethodPair = (rawPayee: string, rawMethod: string) => {
    const payeeVal = (rawPayee || '').trim();
    const methodVal = (rawMethod || '').trim();
    if (!payeeVal || !methodVal) return;
    if (/^column_[a-z]+$/i.test(payeeVal) || /^column_[a-z]+$/i.test(methodVal)) return;
    const low = payeeVal.toLowerCase();
    const norm = normalizePayeeLookupKey(payeeVal);
    recommendedPayMethodMap[low] = methodVal;
    if (norm) {
      recommendedPayMethodMap[norm] = methodVal;
    }
    if (!seenPayeeLookups.has(low)) {
      seenPayeeLookups.add(low);
      payMethodLookups.push({ payee: payeeVal, payMethod: methodVal });
    }
  };

  if (lutDropdownTab) {
    // Check if row 1 Col A is data rather than a header label
    const headerA = (lutDropdownTab.headers[0] || '').trim();
    if (
      headerA &&
      !/^column_a$/i.test(headerA) &&
      !/^(transaction\s*type|soa\s*type|type|bill\s*type|dropdown|category|options|list)$/i.test(headerA)
    ) {
      pushType(headerA);
    }

    // Check if row 1 H:I is data rather than header labels
    const headerH = (lutDropdownTab.headers[7] || '').trim();
    const headerI = (lutDropdownTab.headers[8] || '').trim();
    if (
      headerH &&
      headerI &&
      !/^column_[a-z]+$/i.test(headerH) &&
      !/^column_[a-z]+$/i.test(headerI) &&
      !/^(payee|biller|provider|utility|vendor|merchant|account|company)$/i.test(headerH) &&
      !/^(payment|pay\s*type|pay\s*method|payment\s*type|payment\s*method|method|mode|mode\s*of\s*payment|reco|recommended|suggested)/i.test(
        headerI
      )
    ) {
      pushPayMethodPair(headerH, headerI);
    }

    for (const row of lutDropdownTab.rows) {
      pushType(row.values[0] || '');
      pushPayMethodPair(row.values[7] || '', row.values[8] || '');
    }
  }
  // Always ensure 'Advance Payment' is selectable even if LUT_Dropdown Col A hasn't added it yet
  pushType('Advance Payment');

  //    - Columns K:O (dynamic header match with positional fallback):
  //      RFP Format templates + EBanking Remark / Name / Account lookup
  const rfpFormatTemplates: RfpFormatTemplate[] = [];
  const seenFormats = new Set<string>();
  const ebankingLookups: EBankingLookupEntry[] = [];
  const seenEbanking = new Set<string>();

  const inferFormatMeta = (
    template: string,
    index: number
  ): { label: string; categoryHint: RfpFormatTemplate['categoryHint'] } => {
    const low = template.toLowerCase();
    if (low.includes('streetlight')) {
      return { label: 'SME Streetlights Expense', categoryHint: 'streetlights' };
    }
    if (low.includes('water')) {
      return { label: 'SME Company Use Water Expense', categoryHint: 'water' };
    }
    if (low.includes('electric')) {
      return { label: 'SME Company Use Electricity Expense', categoryHint: 'electricity' };
    }
    const firstLine = template.split(/\r?\n/)[0]?.replace(/^payment\s*for\s*:\s*/i, '').trim();
    return {
      label: firstLine || `RFP Format #${index + 1}`,
      categoryHint: 'general',
    };
  };

  const pushRfpFormat = (raw: string) => {
    const val = (raw || '').trim();
    if (!val || /^column_[a-z]+$/i.test(val) || /^rfp\s*format$/i.test(val)) return;
    const key = val.replace(/\s+/g, ' ').toLowerCase();
    if (seenFormats.has(key)) return;
    seenFormats.add(key);
    const meta = inferFormatMeta(val, rfpFormatTemplates.length);
    rfpFormatTemplates.push({
      id: `fmt-${rfpFormatTemplates.length + 1}`,
      label: meta.label,
      categoryHint: meta.categoryHint,
      template: val,
    });
  };

  const pushEbankingEntry = (rawRemark: string, rawName: string, rawAccount: string) => {
    const remark = (rawRemark || '').trim();
    const accountName = (rawName || '').trim();
    const accountNo = (rawAccount || '').trim();
    if (!remark && !accountName && !accountNo) return;
    if (/^e-?banking\s*remark$/i.test(remark) || /^column_[a-z]+$/i.test(remark)) return;
    const key = `${remark.toLowerCase()}|${accountNo.toLowerCase()}`;
    if (seenEbanking.has(key)) return;
    seenEbanking.add(key);
    ebankingLookups.push({
      remark: remark || accountName,
      accountName: accountName || remark,
      accountNo,
    });
  };

  if (lutDropdownTab) {
    const hIdx = buildHeaderIndex(lutDropdownTab.headers);
    const findIdx = (aliases: string[]): number => {
      for (const alias of aliases) {
        const idx = hIdx.get(normalizeHeader(alias));
        if (idx !== undefined) return idx;
      }
      return -1;
    };

    const fmtIdx = findIdx(['RFP Format', 'RFP Particulars', 'Particulars Format', 'RFP Template']);
    const ebRemarkIdx = findIdx(['EBanking Remark', 'E-Banking Remark', 'Ebanking Remark', 'Expected Ebanking']);
    const ebNameIdx = findIdx(['Ebanking Name', 'EBanking Name', 'E-Banking Name', 'Account Name']);
    const ebAcctIdx = findIdx(['EBanking Account', 'Ebanking Account', 'E-Banking Account', 'Account No']);

    for (const row of lutDropdownTab.rows) {
      if (fmtIdx >= 0) {
        pushRfpFormat(row.values[fmtIdx] || '');
      } else {
        // Fallback scan Col K (10) / Col L (11) if header was blank
        const kVal = (row.values[10] || '').trim();
        if (kVal.toUpperCase().includes('PAYMENT FOR:')) {
          pushRfpFormat(kVal);
        }
      }

      if (ebRemarkIdx >= 0 || ebNameIdx >= 0 || ebAcctIdx >= 0) {
        pushEbankingEntry(
          ebRemarkIdx >= 0 ? row.values[ebRemarkIdx] || '' : '',
          ebNameIdx >= 0 ? row.values[ebNameIdx] || '' : '',
          ebAcctIdx >= 0 ? row.values[ebAcctIdx] || '' : ''
        );
      }
    }
  }

  // Fallback defaults matching verified LUT_Dropdown K:O definitions when sheet cols aren't fetched yet
  if (rfpFormatTemplates.length === 0) {
    pushRfpFormat(
      'PAYMENT FOR: SME COMPANY USE ELECTRICITY EXPENSE AT \nFOR: [YEAR][MONTH]\nACCOUNT NUMBER:'
    );
    pushRfpFormat(
      'PAYMENT FOR: SME COMPANY USE WATER EXPENSE AT\nFOR: [YEAR][MONTH]\nACCOUNT NUMBER:'
    );
    pushRfpFormat(
      'PAYMENT FOR: SME STREETLIGHTS EXPENSE AT\nFOR: [YEAR][MONTH]\nACCOUNT NUMBER:'
    );
  }
  if (ebankingLookups.length === 0) {
    pushEbankingEntry('EO Funds', 'JONATHAN MERQUIADO', '6583922148520');
    pushEbankingEntry('ELouie Payroll', 'LOUIE SARMIENTO', '6583796473690');
  }

  const transactionTypes =
    colATypes.length > 0 ? colATypes : Array.from(SOA_ACTIVE_TRANSACTION_TYPES);

  // 2.5 Parse CV_OR (Official Receipts / Receipts register)
  const cvOrHeaders =
    cvOrTab && !cvOrTab.missing && cvOrTab.headers.length > 0
      ? cvOrTab.headers
      : Array.from(DEFAULT_CV_OR_HEADERS);
  const cvOrAll: CvOrRecord[] = [];
  const cvOrByRfpNo = new Map<string, CvOrRecord[]>();

  if (cvOrTab && !cvOrTab.missing && cvOrTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(cvOrTab.headers);
    for (const row of cvOrTab.rows) {
      const developer = getCellByAliases(row, hIdx, ['Developer', 'Company', 'Entity']);
      const rfpNo = getCellByAliases(row, hIdx, ['RFP No', 'RFP_No', 'RFP ID', 'RFP']);
      const cvNo = getCellByAliases(row, hIdx, ['CV No', 'CV Number', 'CV_No', 'CV']);
      const cvDateRaw = getCellByAliases(row, hIdx, ['CV Date']);
      const rawReceiptType = getCellByAliases(row, hIdx, ['Receipt Type', 'OR Type', 'Receipt', 'OR No']);
      const receiptDateRaw = getCellByAliases(row, hIdx, ['Receipt Date', 'OR Date', 'Payment Date']);
      const explicitAccountNo = getCellByAliases(row, hIdx, ['Account No', 'Account_No', 'AccountNo']);
      const explicitReceiptNo = getCellByAliases(row, hIdx, ['Receipt No', 'OR Number', 'OR #', 'Reference No']);
      const explicitAmount = parseMoneyString(
        getCellByAliases(row, hIdx, ['Amount', 'Receipt Amount', 'Total'])
      );

      // Unpack metadata encoded into Receipt Type by compact 6-column CV_OR sheets, e.g.:
      // "Official Receipt #12345 (Acct 202505-070 · ₱1,200.00)"
      let receiptType = rawReceiptType;
      let accountNo = explicitAccountNo;
      let receiptNo = explicitReceiptNo;
      let amount = explicitAmount;

      if (rawReceiptType) {
        let working = rawReceiptType.trim();
        const parenMatch = /\(([^()]+)\)\s*$/.exec(working);
        if (parenMatch) {
          const inner = parenMatch[1];
          const segments = inner
            .split(/\s*[\u00B7|]\s*/)
            .map((s) => s.trim())
            .filter(Boolean);
          const remainingSegments: string[] = [];
          for (const seg of segments) {
            const acctMatch = /^Acct\.?\s+(.+)$/i.exec(seg);
            if (acctMatch) {
              if (!accountNo) accountNo = acctMatch[1].trim();
              continue;
            }
            const amtMatch = /^[\u20B1]\s*([\d,]+(?:\.\d+)?)$/.exec(seg);
            if (amtMatch) {
              if (!amount) amount = parseMoneyString(amtMatch[1]);
              continue;
            }
            remainingSegments.push(seg);
          }
          working = working.slice(0, parenMatch.index).trim();
          if (remainingSegments.length > 0) {
            working = `${working} (${remainingSegments.join(' Â· ')})`.trim();
          }
        }
        const hashMatch = /\s+#([^\s(]+)\s*$/.exec(working);
        if (hashMatch) {
          if (!receiptNo) receiptNo = hashMatch[1].trim();
          working = working.slice(0, hashMatch.index).trim();
        }
        if (working) {
          receiptType = working;
        }
      }

      if (!rfpNo && !cvNo && !receiptType && !developer) continue;

      const rec: CvOrRecord = {
        rowIndex: row.rowIndex,
        developer,
        rfpNo,
        cvNo,
        cvDate: parseSheetDateToIso(cvDateRaw) || cvDateRaw,
        receiptType,
        receiptDate: parseSheetDateToIso(receiptDateRaw) || receiptDateRaw,
        accountNo,
        receiptNo,
        amount,
      };
      cvOrAll.push(rec);

      if (rfpNo) {
        const key = buildRfpCompositeKey(developer, rfpNo);
        const list = cvOrByRfpNo.get(key) || [];
        list.push(rec);
        cvOrByRfpNo.set(key, list);
      }
    }
  }

  // 3. Parse RFP_Request (full records + batch grouping) and Migrated_Bills_2026
  const duplicateIndex = new Map<string, DuplicateMatch[]>();
  const rfpSoaIdMap = new Map<string, RfpRecord>(); // normalized SOA ID -> active RfpRecord
  const rfpComboMap = new Map<string, RfpRecord>(); // duplicateKey -> active RfpRecord
  const rfpHeaders =
    rfpTab && !rfpTab.missing && rfpTab.headers.length > 0
      ? rfpTab.headers
      : Array.from(DEFAULT_RFP_HEADERS);
  const rfpAll: RfpRecord[] = [];

  let rfpCount = 0;
  if (rfpTab && rfpTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(rfpTab.headers);
    for (const row of rfpTab.rows) {
      const requestId = getCellByAliases(row, hIdx, ['Request ID', 'SOA ID', 'SOA_ID', 'SOA Ref', 'SOA']);
      const rfpNo = getCellByAliases(row, hIdx, ['RFP No', 'RFP ID', 'RFP_ID', 'Control No']);
      const rfpRef = rfpNo || requestId || `RFP Row #${row.rowIndex}`;
      const accountNo = getCellByAliases(row, hIdx, [
        'Account_No',
        'Account No',
        'AccountNo',
        'Account Number',
      ]);
      const year = normalizeYearValue(getCellByAliases(row, hIdx, ['Year', 'Billing Year']));
      const month = normalizeMonthName(getCellByAliases(row, hIdx, ['Month', 'Billing Month']));
      const transactionType =
        getCellByAliases(row, hIdx, ['Transaction Type', 'SOA Type', 'Bill Type']) || 'Bills';
      const accountStatus = getCellByAliases(row, hIdx, ['Account Status']);
      const biller = getCellByAliases(row, hIdx, ['Biller', 'Payee', 'Utility', 'Provider']);
      const site = getCellByAliases(row, hIdx, ['Site', 'Site Code', 'SiteCode']);
      const developer = getCellByAliases(row, hIdx, ['Developer', 'Company', 'Entity']);
      const rfpCategory = getCellByAliases(row, hIdx, ['Type']);
      const submittedRaw = getCellByAliases(row, hIdx, ['Submitted', 'Date Submitted', 'Submitted At']);
      const link = getCellByAliases(row, hIdx, ['Link', 'Drive Folder Link'], true);
      const dateFromRaw = getCellByAliases(row, hIdx, ['Date From', 'From', 'Cycle From']);
      const dateToRaw = getCellByAliases(row, hIdx, ['Date To', 'To', 'Cycle To']);
      const dueDateRaw = getCellByAliases(row, hIdx, ['Due Date']);
      const consumption = getCellByAliases(row, hIdx, ['Consumption']);
      const payType = getCellByAliases(row, hIdx, ['Pay Type', 'Payment Type', 'Pay Method']);
      const rfpDateRaw = getCellByAliases(row, hIdx, ['RFP Date']);
      const rfpAmount = parseMoneyString(
        getCellByAliases(row, hIdx, ['RFP Amount', 'Total Due', 'Amount'])
      );
      const rfpCancel = getCellByAliases(row, hIdx, ['RFP Cancel', 'Cancel']);
      const rfpStatus = getCellByAliases(row, hIdx, ['RFP Status', 'Status']);
      const cvNumber = getCellByAliases(row, hIdx, ['CV Number', 'CV No', 'CV_No']);
      const cvDateRaw = getCellByAliases(row, hIdx, ['CV Date']);
      const cvReceivedDateRaw = getCellByAliases(row, hIdx, [
        'Date Received',
        'CV Date Received',
        'CV Received Date',
        'Received Date',
      ]);
      const paymentDateRaw = getCellByAliases(row, hIdx, ['Payment Date']);
      const expectedEbanking = getCellByAliases(row, hIdx, [
        'Expected Ebanking',
        'Expected E-Banking',
        'EBanking Remark',
        'E-Banking',
      ]);

      if (!requestId && !accountNo && !rfpNo && !biller) continue;

      const statusLow = rfpStatus.toLowerCase();
      const cancelLow = rfpCancel.toLowerCase();
      const isCancelled =
        isCancelledSoaType(statusLow) ||
        statusLow.includes('cancel') ||
        statusLow.includes('removed') ||
        statusLow === 'void' ||
        isCancelledSoaType(cancelLow) ||
        cancelLow.includes('cancel') ||
        cancelLow.includes('removed') ||
        rfpNo.toLowerCase().endsWith('-removed') ||
        cancelLow === 'yes' ||
        cancelLow === 'true' ||
        cancelLow === '1' ||
        cancelLow === 'x';

      const payTypeLow = payType.toLowerCase();
      const isOnlineLiquidation =
        rfpCategory.toLowerCase().includes('online') ||
        rfpCategory.toLowerCase().includes('liquidat') ||
        payTypeLow.includes('online') ||
        payTypeLow.includes('liquidat') ||
        payTypeLow === 'prf' ||
        payTypeLow.includes('prf') ||
        payTypeLow.includes('e-bank') ||
        payTypeLow.includes('ebank') ||
        statusLow.includes('liquidat');

      const rfpRec: RfpRecord = {
        rowIndex: row.rowIndex,
        requestId,
        accountNo,
        year,
        month,
        transactionType,
        accountStatus,
        biller,
        site,
        developer,
        rfpCategory,
        submitted: parseSheetDateToIso(submittedRaw) || submittedRaw,
        link,
        dateFrom: parseSheetDateToIso(dateFromRaw) || dateFromRaw,
        dateTo: parseSheetDateToIso(dateToRaw) || dateToRaw,
        dueDate: parseSheetDateToIso(dueDateRaw) || dueDateRaw,
        consumption,
        payType,
        rfpNo,
        rfpDate: parseSheetDateToIso(rfpDateRaw) || rfpDateRaw,
        rfpAmount,
        rfpCancel,
        rfpStatus,
        cvNumber,
        cvDate: parseSheetDateToIso(cvDateRaw) || cvDateRaw,
        cvReceivedDate: parseSheetDateToIso(cvReceivedDateRaw) || cvReceivedDateRaw,
        paymentDate: parseSheetDateToIso(paymentDateRaw) || paymentDateRaw,
        expectedEbanking,
        isCancelled,
        isOnlineLiquidation,
      };
      rfpAll.push(rfpRec);

      if (isCancelled) continue;

      if (requestId || accountNo || rfpNo) {
        rfpCount += 1;
      }

      if (requestId) {
        rfpSoaIdMap.set(requestId.trim().toLowerCase(), rfpRec);
      }

      const key = buildDuplicateKey(accountNo, year, month, transactionType);
      if (key) {
        rfpComboMap.set(key, rfpRec);
        addDuplicateToIndex(duplicateIndex, key, {
          source: 'RFP_Request',
          referenceId: rfpRef,
          rowIndex: row.rowIndex,
          accountNo: extractBaseAccountNo(accountNo),
          year,
          month,
          type: transactionType,
        });
      }
    }
  }

  // Group RFP rows by (Developer + RFP No) AND active/cancelled partition so a cancelled row
  // never collides with or inflates an active RFP sharing the same (Developer + RFP No).
  const rfpGroupMap = new Map<string, RfpRecord[]>();
  for (const rfp of rfpAll) {
    const baseKey = rfp.rfpNo
      ? buildRfpCompositeKey(rfp.developer, rfp.rfpNo)
      : `row-${rfp.rowIndex}`;
    const gKey = rfp.isCancelled ? `${baseKey}::cancelled` : baseKey;
    const list = rfpGroupMap.get(gKey) || [];
    list.push(rfp);
    rfpGroupMap.set(gKey, list);
  }

  const rfpGroups: RfpBatchGroup[] = [];
  for (const [groupKey, rows] of rfpGroupMap.entries()) {
    const first = rows[0];
    const rfpNo = first.rfpNo || `Row #${first.rowIndex}`;
    const rfpDate = rows.find((r) => r.rfpDate)?.rfpDate || '';
    const developer = rows.find((r) => r.developer)?.developer || '';
    const payType = rows.find((r) => r.payType)?.payType || '';
    const isOnlineLiquidation = rows.some((r) => r.isOnlineLiquidation);
    const isCancelled = rows.every((r) => r.isCancelled);
    const hasMigratedSource = rows.some((r) => isMigratedSoaId(r.requestId));
    const cvNumber = rows.find((r) => r.cvNumber)?.cvNumber || '';
    const cvDate = rows.find((r) => r.cvDate)?.cvDate || '';
    const cvReceivedDate = rows.find((r) => r.cvReceivedDate)?.cvReceivedDate || '';
    const paymentDate = rows.find((r) => r.paymentDate)?.paymentDate || '';
    const expectedEbanking = rows.find((r) => r.expectedEbanking)?.expectedEbanking || '';
    const cancelReason = rows.find((r) => r.rfpCancel)?.rfpCancel || '';
    const orReceipts = first.rfpNo ? getCvOrForRfp(cvOrByRfpNo, developer, first.rfpNo) : [];

    const uniqueBillers = Array.from(new Set(rows.map((r) => r.biller).filter(Boolean)));
    const billerSummary =
      uniqueBillers.length === 0
        ? '—'
        : uniqueBillers.length === 1
        ? uniqueBillers[0]
        : `${uniqueBillers[0]} +${uniqueBillers.length - 1}`;

    const totalAmount = rows.reduce((sum, r) => sum + (parseMoneyNumber(r.rfpAmount) ?? 0), 0);
    const statusesLow = rows.map((r) => r.rfpStatus.toLowerCase());

    let stage: RfpStage = 'Pending CV';
    if (isCancelled) {
      stage = 'Cancelled';
    } else if (isOnlineLiquidation) {
      if (
        cvNumber ||
        statusesLow.some((s) => (s.includes('paid') && s.includes('liquidat')) || s === 'liquidated')
      ) {
        stage = 'Paid & Liquidated';
      } else {
        stage = 'Pending CV';
      }
    } else if (
      orReceipts.length > 0 ||
      statusesLow.some((s) => s === 'paid' || s.includes('paid')) ||
      (cvNumber && paymentDate)
    ) {
      stage = 'Paid';
    } else if (cvNumber || statusesLow.some((s) => s.includes('cheque') || s.includes('check'))) {
      stage = 'Cheque Released';
    }

    rfpGroups.push({
      groupKey,
      rfpNo,
      rfpDate,
      developer,
      billerSummary,
      payType,
      isOnlineLiquidation,
      isCancelled,
      isMultiAccount: rows.length > 1,
      accountCount: rows.length,
      totalAmount,
      cvNumber,
      cvDate,
      cvReceivedDate,
      paymentDate,
      expectedEbanking,
      cancelReason,
      stage,
      rows,
      orReceipts,
      sourceOrigin: 'RFP_Request',
      hasMigratedSource,
    });
  }

  // Sort RFP groups newest date / highest row first
  rfpGroups.sort((a, b) => {
    const dateCmp = (b.rfpDate || '').localeCompare(a.rfpDate || '');
    if (dateCmp !== 0) return dateCmp;
    return (b.rows[0]?.rowIndex || 0) - (a.rows[0]?.rowIndex || 0);
  });

  const migratedAll: MigratedBillRecord[] = [];
  let migratedCount = 0;
  if (migratedTab && migratedTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(migratedTab.headers);
    for (const row of migratedTab.rows) {
      const refId =
        getCellByAliases(row, hIdx, ['Reference ID', 'SOA ID', 'Request ID', 'RFP ID', 'RFP No', 'ID', 'Ref']) ||
        `Migrated Row #${row.rowIndex}`;
      const accountNo = getCellByAliases(row, hIdx, [
        'Account No',
        'Account_No',
        'AccountNo',
        'Account Number',
      ]);
      const year = normalizeYearValue(getCellByAliases(row, hIdx, ['Year', 'Billing Year']));
      const month = normalizeMonthName(getCellByAliases(row, hIdx, ['Month', 'Billing Month']));
      const type =
        getCellByAliases(row, hIdx, ['Transaction Type', 'Type', 'SOA Type', 'Bill Type']) ||
        'Bills';
      const biller = getCellByAliases(row, hIdx, ['Biller', 'Payee', 'Utility']);
      const site = getCellByAliases(row, hIdx, ['Site', 'Site Code']);
      const developer = getCellByAliases(row, hIdx, ['Developer', 'Company']);
      const consumption = getCellByAliases(row, hIdx, ['Consumption']);
      const amount = parseMoneyString(
        getCellByAliases(row, hIdx, ['RFP Amount', 'Total Due', 'Amount', 'Total Amount'])
      );
      const rfpNo = getCellByAliases(row, hIdx, ['RFP No', 'RFP ID', 'RFP']);
      const cvNo = getCellByAliases(row, hIdx, ['CV Number', 'CV No', 'CV']);
      const migrationStatus = getCellByAliases(row, hIdx, ['Migration Status']);
      const rfpCancel = getCellByAliases(row, hIdx, [
        'RFP Cancel',
        'Cancel',
        'RFP Cancelled',
        'Cancelled',
        'Cancel Reason',
      ]);
      const migrationNotes = getCellByAliases(row, hIdx, ['Migration Notes']);
      const status =
        getCellByAliases(row, hIdx, ['RFP Status', 'Status']) ||
        migrationStatus ||
        'Migrated';
      const rfpCancelClean = rfpCancel.trim();
      const hasTruthyRfpCancel =
        Boolean(rfpCancelClean) &&
        !/^(false|no|0|-|—|n\/a|none)$/i.test(rfpCancelClean);
      const hasCancelNote =
        /\bcancel(?:led|ed)?\b/i.test(migrationNotes) &&
        !/\bnot\s+cancel(?:led|ed)?\b/i.test(migrationNotes);
      const isCancelled =
        hasTruthyRfpCancel ||
        /cancel/i.test(migrationStatus) ||
        /cancel/i.test(status) ||
        hasCancelNote;
      const isDuplicateSuperseded = /duplicate_superseded/i.test(migrationStatus);
      const isPromotedToLive = /migrated_to_live|promoted_to_live|closed_in_old_db/i.test(migrationStatus);

      const legacyRow = getCellByAliases(row, hIdx, ['Legacy Row']);
      const feeAllocationMode = getCellByAliases(row, hIdx, ['Fee Allocation Mode']);
      const cvMatchQuality = getCellByAliases(row, hIdx, ['CV Match Quality']);
      const dateSubmitted = parseSheetDateToIso(
        getCellByAliases(row, hIdx, ['Date Submitted', 'Submitted'])
      );
      const dateFrom = parseSheetDateToIso(getCellByAliases(row, hIdx, ['Date From', 'From']));
      const dateTo = parseSheetDateToIso(getCellByAliases(row, hIdx, ['Date To', 'To']));
      const dueDate = parseSheetDateToIso(getCellByAliases(row, hIdx, ['Due Date']));
      const link = sanitizeExternalUrl(getCellByAliases(row, hIdx, ['Link', 'Attachment']));
      const payType = getCellByAliases(row, hIdx, ['Pay Type', 'Payment Type']);
      const rfpDate = parseSheetDateToIso(getCellByAliases(row, hIdx, ['RFP Date']));
      const rfpAmount = parseMoneyString(
        getCellByAliases(row, hIdx, ['RFP Amount', 'Amount'])
      );
      const expectedEbanking = getCellByAliases(row, hIdx, ['Expected Ebanking', 'EBanking']);
      const cvDate = parseSheetDateToIso(getCellByAliases(row, hIdx, ['CV Date']));
      const cvReceivedDate = parseSheetDateToIso(
        getCellByAliases(row, hIdx, ['Date Received', 'CV Received'])
      );
      const paymentDate = parseSheetDateToIso(getCellByAliases(row, hIdx, ['Payment Date']));
      const orSummary = getCellByAliases(row, hIdx, ['OR Summary']);
      const orCountRaw = Number(getCellByAliases(row, hIdx, ['OR Count']) || '0');
      const orCount = Number.isFinite(orCountRaw) ? orCountRaw : 0;
      const receiptTypes = getCellByAliases(row, hIdx, ['Receipt Types']);

      if (accountNo) {
        migratedCount += 1;
        migratedAll.push({
          rowIndex: row.rowIndex,
          referenceId: refId,
          accountNo: extractBaseAccountNo(accountNo),
          year,
          month,
          type,
          biller,
          site,
          developer,
          consumption,
          amount,
          rfpNo,
          cvNo,
          status,
          legacyRow,
          migrationStatus,
          feeAllocationMode,
          cvMatchQuality,
          migrationNotes,
          dateSubmitted,
          dateFrom,
          dateTo,
          dueDate,
          link,
          payType,
          rfpDate,
          rfpAmount,
          rfpCancel,
          expectedEbanking,
          cvDate,
          cvReceivedDate,
          paymentDate,
          orSummary,
          orCount,
          receiptTypes,
          isCancelled,
          isDuplicateSuperseded,
          isPromotedToLive,
        });
      }

      // Only active (non-cancelled, non-superseded, non-promoted) migrated bills block duplicate live SOAs
      if (!isCancelled && !isDuplicateSuperseded && !isPromotedToLive) {
        const key = buildDuplicateKey(accountNo, year, month, type);
        if (key) {
          addDuplicateToIndex(duplicateIndex, key, {
            source: 'Migrated_Bills_2026',
            referenceId: refId,
            rowIndex: row.rowIndex,
            accountNo: extractBaseAccountNo(accountNo),
            year,
            month,
            type,
          });
        }
      }
    }
  }

  // 4. Parse Online_Payment tab so SOA records know if they are queued/paid online
  //    (Rows marked "Moved to Cheque" are excluded from active onlinePaymentSoaIds so they return to Regular Cheque RFP!)
  const onlinePaymentTabMissing = Boolean(onlinePaymentTab?.missing);
  const onlinePaymentHeadersEmpty = Boolean(
    !onlinePaymentTabMissing && (!onlinePaymentTab || onlinePaymentTab.headers.length === 0)
  );
  const onlinePaymentHeaders =
    onlinePaymentTab && onlinePaymentTab.headers.length > 0
      ? onlinePaymentTab.headers
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const onlinePaymentRows: OnlinePaymentRecord[] = [];
  const onlinePaymentSoaIds = new Set<string>();
  const onlinePaymentCombos = new Set<string>();
  const onlinePaymentBySoaId = new Map<string, OnlinePaymentRecord>();
  const onlinePaymentByCombo = new Map<string, OnlinePaymentRecord>();
  const movedToChequeSoaIds = new Set<string>();
  const movedToChequeCombos = new Set<string>();

  if (onlinePaymentTab && !onlinePaymentTab.missing && onlinePaymentTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(onlinePaymentTab.headers);
    for (const row of onlinePaymentTab.rows) {
      const cells: Record<string, string> = {};
      onlinePaymentTab.headers.forEach((header, idx) => {
        const linkVal = row.links?.[String(idx)];
        const dispVal = (row.values[idx] || '').trim();
        cells[header] = linkVal || dispVal;
      });

      const soaId = getCellByAliases(row, hIdx, [
        'SOA ID',
        'SOA_ID',
        'SOA Ref',
        'SOA',
        'Reference ID',
        'Request ID',
      ]);
      const type =
        getCellByAliases(row, hIdx, ['Type', 'Transaction Type', 'SOA Type', 'Bill Type']) || '';
      const year = normalizeYearValue(getCellByAliases(row, hIdx, ['Year', 'Billing Year']));
      const month = normalizeMonthName(getCellByAliases(row, hIdx, ['Month', 'Billing Month']));
      const accountNo = getCellByAliases(row, hIdx, [
        'Account No',
        'Account_No',
        'AccountNo',
        'Account Number',
      ]);
      const payee = getCellByAliases(row, hIdx, ['Payee', 'Biller', 'Utility', 'Provider', 'Vendor']);
      const developer = getCellByAliases(row, hIdx, ['Developer', 'Company', 'Entity']);
      const dueDateRaw = getCellByAliases(row, hIdx, ['Due Date', 'AI Due Date']);
      const amountBeforeDue = parseMoneyString(
        getCellByAliases(row, hIdx, ['Amount Before Due', 'Before Due'])
      );
      const totalDue = parseMoneyString(
        getCellByAliases(row, hIdx, ['Total Due', 'Total Amount', 'Amount', 'Amount Due', 'Payable'])
      );
      const payType = getCellByAliases(row, hIdx, [
        'Pay Type',
        'Payment Type',
        'Payment Method',
        'Pay Method',
        'Mode of Payment',
        'Reco Pay Method',
        'Suggested Pay Type',
      ]);
      const status = getCellByAliases(row, hIdx, ['Status', 'Payment Status']);
      const link = getCellByAliases(
        row,
        hIdx,
        ['Link', 'Drive Folder Link', 'Drive Link', 'Bill Link', 'Scan Link'],
        true
      );
      const dateAdded = getCellByAliases(row, hIdx, [
        'Date Added',
        'Added Date',
        'Created At',
        'Timestamp',
        'Date',
      ]);
      const addedBy = getCellByAliases(row, hIdx, ['Added By', 'Encoded By', 'Prepared By', 'User']);
      const paymentDateRaw = getCellByAliases(row, hIdx, ['Payment Date', 'Paid Date', 'Date Paid']);
      const actualAmountPaid = getCellByAliases(row, hIdx, ['Actual Amount Paid', 'Actual Paid', 'Amount Paid']);
      const transactionFee = getCellByAliases(row, hIdx, ['Transaction Fee', 'Tx Fee', 'Convenience Fee']);
      const transferFee = getCellByAliases(row, hIdx, ['Transfer Fee', 'Transfer Fees', 'Bank Fee']);
      const sourceFund = getCellByAliases(row, hIdx, ['Source Fund', 'SourceFund']);
      const channelSourceFund = getCellByAliases(row, hIdx, ['Channel / Source Fund', 'Channel', 'Source Fund']);
      const paymentRef = getCellByAliases(row, hIdx, ['Payment Ref / OR', 'Payment Ref', 'OR No', 'Reference No']);
      const paidBy = getCellByAliases(row, hIdx, ['Paid By', 'Payer']);

      if (!soaId && !accountNo && !payee && !totalDue) continue;

      const unifiedSourceFund = sourceFund || channelSourceFund;
      const opRec: OnlinePaymentRecord = {
        rowIndex: row.rowIndex,
        soaId,
        type,
        year,
        month,
        accountNo,
        payee,
        developer,
        dueDate: parseSheetDateToIso(dueDateRaw) || dueDateRaw,
        amountBeforeDue,
        totalDue,
        payType,
        status,
        link,
        dateAdded,
        addedBy,
        paymentDate: parseSheetDateToIso(paymentDateRaw) || paymentDateRaw,
        actualAmountPaid,
        transactionFee,
        transferFee,
        sourceFund: unifiedSourceFund,
        channelSourceFund: channelSourceFund || unifiedSourceFund,
        paymentRef,
        paidBy,
        cells,
      };
      onlinePaymentRows.push(opRec);

      const movedToCheque = isMovedToChequeStatus(status);
      if (movedToCheque) {
        if (soaId) {
          movedToChequeSoaIds.add(soaId.trim().toLowerCase());
        }
        const combo = buildDuplicateKey(accountNo, year, month, type || 'Bills');
        if (combo) {
          movedToChequeCombos.add(combo);
        }
      } else {
        if (soaId) {
          const lowId = soaId.trim().toLowerCase();
          onlinePaymentSoaIds.add(lowId);
          onlinePaymentBySoaId.set(lowId, opRec);
        }
        const combo = buildDuplicateKey(accountNo, year, month, type || 'Bills');
        if (combo) {
          onlinePaymentCombos.add(combo);
          onlinePaymentByCombo.set(combo, opRec);
        }
      }
    }
  }

  // 5. Parse LUT_Accnts & IR_SiteSub so SOA records reliably resolve Payee/Biller & Developer
  //    even when live SOA has 16 columns (A:P) without a dedicated Payee column.
  const accountLookupMap = new Map<string, AccountLookupEntry>();
  const requestIdBillerMap = new Map<
    string,
    { payee: string; site: string; developer: string; dateSubmitted: string }
  >();

  // Seed from Online_Payment (already stores SOA ID -> Payee)
  for (const op of onlinePaymentRows) {
    if (op.soaId && op.payee) {
      requestIdBillerMap.set(op.soaId.trim().toLowerCase(), {
        payee: op.payee,
        site: '',
        developer: op.developer,
        dateSubmitted: '',
      });
    }
    if (op.accountNo && op.payee && !accountLookupMap.has(normalizeAccountKey(op.accountNo))) {
      accountLookupMap.set(normalizeAccountKey(op.accountNo), {
        accountNo: extractBaseAccountNo(op.accountNo),
        compositeAccount: op.accountNo,
        site: '',
        payee: op.payee,
        developer: op.developer,
      });
    }
  }

  // Parse LUT_Billers (canonical biller directory â€” enriches recommendedPayMethodMap while keeping LUT_Dropdown as fallback)
  const billers: BillerRecord[] = [];
  if (lutBillersTab && !lutBillersTab.missing && lutBillersTab.rows.length > 0) {
    const bIdx = buildHeaderIndex(lutBillersTab.headers);
    for (const row of lutBillersTab.rows) {
      const billerName =
        getCellByAliases(row, bIdx, ['BillerName', 'Biller Name', 'Biller']) ||
        (row.values[2] || '').trim();
      if (!billerName) continue;
      const billerId =
        getCellByAliases(row, bIdx, ['BillerID', 'Biller ID']) ||
        (row.values[0] || '').trim() ||
        `BIL-${String(row.rowIndex - 1).padStart(3, '0')}`;
      const billerCode =
        getCellByAliases(row, bIdx, ['BillerCode', 'Biller Code', 'Code']) ||
        (row.values[1] || '').trim();
      const legalPayeeName =
        getCellByAliases(row, bIdx, ['LegalPayeeName', 'Legal Payee Name', 'Payee Name']) ||
        (row.values[3] || '').trim();
      const utilityType =
        (
          getCellByAliases(row, bIdx, ['UtilityType', 'Utility Type', 'Type']) ||
          (row.values[4] || '').trim() ||
          'POWER'
        ).toUpperCase();
      const defaultPayType =
        getCellByAliases(row, bIdx, ['DefaultPayType', 'Default Pay Type', 'Pay Type']) ||
        (row.values[5] || '').trim();
      const defaultRfpFormat =
        getCellByAliases(row, bIdx, ['DefaultRfpFormat', 'Default RFP Format', 'RFP Format']) ||
        (row.values[6] || '').trim();
      const aliasesRaw =
        getCellByAliases(row, bIdx, ['Aliases', 'OCR Aliases', 'Variants']) ||
        (row.values[7] || '').trim();
      const aliases = aliasesRaw
        ? aliasesRaw
            .split('|')
            .map((a) => a.trim())
            .filter(Boolean)
        : [];
      const paymentNotes =
        getCellByAliases(row, bIdx, ['PaymentNotes', 'Payment Notes', 'Notes']) ||
        (row.values[8] || '').trim();
      const status =
        (
          getCellByAliases(row, bIdx, ['Status']) ||
          (row.values[9] || '').trim() ||
          'ACTIVE'
        ).toUpperCase();
      const updatedAt =
        getCellByAliases(row, bIdx, ['UpdatedAt', 'Updated At']) ||
        (row.values[10] || '').trim();
      const updatedBy =
        getCellByAliases(row, bIdx, ['UpdatedBy', 'Updated By']) ||
        (row.values[11] || '').trim();

      billers.push({
        rowIndex: row.rowIndex,
        billerId,
        billerCode,
        billerName,
        legalPayeeName,
        utilityType,
        defaultPayType,
        defaultRfpFormat,
        aliases,
        paymentNotes,
        status,
        updatedAt,
        updatedBy,
      });

      if (defaultPayType && status !== 'INACTIVE') {
        pushPayMethodPair(billerName, defaultPayType);
        if (legalPayeeName) pushPayMethodPair(legalPayeeName, defaultPayType);
        for (const al of aliases) {
          pushPayMethodPair(al, defaultPayType);
        }
      }
    }
  }

  // Parse LUT_AccntUsage (effective-dated: Col A = Date, Col B = Account ID, Col C = AccountNo, Col D = Used For)
  const usageEntriesAll: AccountUsageEntry[] = [];
  const accountUsageMap = new Map<string, string>();
  if (lutAccntUsageTab && lutAccntUsageTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(lutAccntUsageTab.headers);
    for (const row of lutAccntUsageTab.rows) {
      const dateRaw =
        getCellByAliases(row, hIdx, ['Date', 'Effective Date']) ||
        (row.values[0] || '').trim();
      const dateIso = parseSheetDateToIso(dateRaw) || dateRaw;
      const accntId =
        getCellByAliases(row, hIdx, ['Account ID', 'AccntID', 'AccountID']) ||
        (row.values[1] || '').trim();
      const acc =
        getCellByAliases(row, hIdx, ['AccountNo', 'Account No', 'Account_No', 'Account Number']) ||
        (row.values[2] || '').trim();
      const usedFor =
        getCellByAliases(row, hIdx, ['Used For', 'UsedFor', 'Usage', 'Purpose']) ||
        (row.values[3] || '').trim();
      const location =
        getCellByAliases(row, hIdx, ['Location', 'Blk & Lot', 'Blk&Lot', 'Service Location']) ||
        (row.values[4] || '').trim();
      if ((accntId || acc) && (usedFor || location)) {
        usageEntriesAll.push({
          rowIndex: row.rowIndex,
          date: dateIso,
          accntId,
          accountNo: acc,
          usedFor,
          location,
        });
      }
    }
  }
  const sortDatedNewestFirst = <T extends { date: string; rowIndex: number }>(list: T[]): T[] =>
    [...list].sort((a, b) => {
      const dCmp = (b.date || '').localeCompare(a.date || '');
      return dCmp !== 0 ? dCmp : b.rowIndex - a.rowIndex;
    });
  for (const u of sortDatedNewestFirst(usageEntriesAll)) {
    if (u.accountNo && !accountUsageMap.has(normalizeAccountKey(u.accountNo))) {
      accountUsageMap.set(normalizeAccountKey(u.accountNo), u.usedFor);
    }
  }

  // Parse LUT_AccntStatus (rolling effective-dated: Col A = Date, Col B = AccountNo, Col C = Status, optional D:F = AccntID, Remarks, User)
  const statusEntriesAll: AccountStatusEntry[] = [];
  if (lutAccntStatusTab && !lutAccntStatusTab.missing && lutAccntStatusTab.rows.length > 0) {
    const sIdx = buildHeaderIndex(lutAccntStatusTab.headers);
    for (const row of lutAccntStatusTab.rows) {
      const dateRaw =
        getCellByAliases(row, sIdx, ['Date', 'Effective Date']) ||
        (row.values[0] || '').trim();
      const dateIso = parseSheetDateToIso(dateRaw) || dateRaw;
      const acc =
        getCellByAliases(row, sIdx, ['AccountNo', 'Account No', 'Account_No', 'Account Number']) ||
        (row.values[1] || '').trim();
      const statusVal =
        (
          getCellByAliases(row, sIdx, ['Status', 'Account Status']) ||
          (row.values[2] || '').trim()
        ).toUpperCase();
      const accntId =
        getCellByAliases(row, sIdx, ['AccntID', 'Account ID', 'AccountID']) ||
        (row.values[3] || '').trim();
      const remarks =
        getCellByAliases(row, sIdx, ['Remarks', 'Reason', 'Notes']) ||
        (row.values[4] || '').trim();
      const user =
        getCellByAliases(row, sIdx, ['User', 'Updated By', 'Actor']) ||
        (row.values[5] || '').trim();
      if ((acc || accntId) && statusVal) {
        statusEntriesAll.push({
          rowIndex: row.rowIndex,
          date: dateIso,
          accountNo: acc,
          status: statusVal,
          accntId,
          remarks,
          user,
        });
      }
    }
  }

  // Parse LUT_Accnts (effective-dated snapshots grouped by permanent AccntID)
  const snapshotsByAccntId = new Map<string, MasterAccountSnapshotRow[]>();
  const accountEquivalenceMap = new Map<string, Set<string>>();
  if (lutAccntsTab && lutAccntsTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(lutAccntsTab.headers);
    for (const row of lutAccntsTab.rows) {
      const dateRaw =
        getCellByAliases(row, hIdx, ['Date', 'Effective Date']) ||
        (row.values[0] || '').trim();
      const dateIso = parseSheetDateToIso(dateRaw) || dateRaw;
      const composite = getCellByAliases(row, hIdx, ['AccountRef', 'Account Number', 'Composite Account']);
      const acc =
        getCellByAliases(row, hIdx, ['AccountNo', 'Account No', 'Account_No']) ||
        extractBaseAccountNo(composite);
      const accAlt = getCellByAliases(row, hIdx, ['AccountNoAlt', 'Alt Account', 'CAN']);
      const accntId =
        getCellByAliases(row, hIdx, ['AccntID', 'Account ID', 'AccountID']) ||
        (row.values[1] || '').trim() ||
        (acc ? `ACC-ROW-${row.rowIndex}` : '');
      if (!accntId && !acc) continue;

      const snap: MasterAccountSnapshotRow = {
        rowIndex: row.rowIndex,
        date: dateIso,
        accntId,
        type: (getCellByAliases(row, hIdx, ['Type', 'Category', 'Utility Type']) || '').toUpperCase(),
        group: getCellByAliases(row, hIdx, ['Group', 'SME Type', 'Expense Group']),
        area: getCellByAliases(row, hIdx, ['Area']),
        site: getCellByAliases(row, hIdx, ['Site', 'SiteCode', 'Site Code']),
        smeType: getCellByAliases(row, hIdx, ['SME Type', 'SMEType', 'RFP Type']) || '',
        biller: getCellByAliases(row, hIdx, ['Biller', 'Payee', 'Utility', 'Provider']),
        modifier: getCellByAliases(row, hIdx, ['Modifier', 'Service Rate', 'Rate']),
        accountRef: composite || acc,
        accountNo: extractBaseAccountNo(acc),
        accountNoAlt: accAlt,
        status: (getCellByAliases(row, hIdx, ['Status']) || '').toUpperCase(),
        user: getCellByAliases(row, hIdx, ['User', 'Updated By']),
      };
      const list = snapshotsByAccntId.get(accntId) || [];
      list.push(snap);
      snapshotsByAccntId.set(accntId, list);
    }
  }

  // Build effective-dated MasterAccountRecord list & accountEquivalenceMap
  const masterAccounts: MasterAccountRecord[] = [];
  for (const [accntId, rawSnaps] of snapshotsByAccntId.entries()) {
    const snaps = sortDatedNewestFirst(rawSnaps);
    const latest = snaps[0];
    if (!latest) continue;

    const linkedSetDisplay = new Set<string>();
    const linkedNormSet = new Set<string>();
    const prevSet = new Set<string>();
    const latestNorm = normalizeAccountKey(latest.accountNo);

    for (const s of snaps) {
      if (s.accountNo) {
        linkedSetDisplay.add(s.accountNo);
        const nk = normalizeAccountKey(s.accountNo);
        if (nk) linkedNormSet.add(nk);
        if (nk && nk !== latestNorm) prevSet.add(s.accountNo);
      }
      if (s.accountNoAlt) {
        linkedSetDisplay.add(s.accountNoAlt);
        const nkAlt = normalizeAccountKey(s.accountNoAlt);
        if (nkAlt) linkedNormSet.add(nkAlt);
      }
    }

    for (const nk of linkedNormSet) {
      accountEquivalenceMap.set(nk, linkedNormSet);
    }

    const usageHistory = sortDatedNewestFirst(
      usageEntriesAll.filter(
        (u) =>
          (u.accntId && u.accntId.toLowerCase() === accntId.toLowerCase()) ||
          (u.accountNo && linkedNormSet.has(normalizeAccountKey(u.accountNo)))
      )
    );
    const statusHistory = sortDatedNewestFirst(
      statusEntriesAll.filter(
        (st) =>
          (st.accntId && st.accntId.toLowerCase() === accntId.toLowerCase()) ||
          (st.accountNo && linkedNormSet.has(normalizeAccountKey(st.accountNo)))
      )
    );

    const developer = latest.site ? siteDeveloperMap.get(latest.site.toLowerCase()) || '' : '';
    const currentUsedFor = usageHistory.find((u) => u.usedFor)?.usedFor || '';
    const currentLocation = usageHistory.find((u) => u.location)?.location || '';
    const currentStatus = statusHistory[0]?.status || latest.status || 'ACTIVE';
    const linkedAccountNos = Array.from(linkedSetDisplay);
    const previousAccountNos = Array.from(prevSet);

    masterAccounts.push({
      accntId,
      currentAccountNo: latest.accountNo,
      currentAccountNoAlt: latest.accountNoAlt,
      accountRef: latest.accountRef || `${latest.accountNo}_${latest.site}_${latest.biller}`,
      utilityType: latest.type || 'POWER',
      group: latest.group,
      area: latest.area,
      site: latest.site,
      developer,
      smeType: latest.smeType || latest.group,
      biller: latest.biller,
      modifier: latest.modifier,
      currentUsedFor,
      currentLocation,
      currentStatus,
      lastUpdatedDate: latest.date,
      lastUpdatedBy: latest.user,
      hasAccountNumberChange: previousAccountNos.length > 0,
      linkedAccountNos,
      previousAccountNos,
      snapshots: snaps,
      usageHistory,
      statusHistory,
      adaptiveDueDay: null,
      adaptiveLastBillPeriod: '',
      adaptiveBillCount: 0,
    });

    const lookupEntry: AccountLookupEntry = {
      accountNo: latest.accountNo,
      compositeAccount: latest.accountRef || latest.accountNo,
      site: latest.site,
      payee: latest.biller,
      developer,
      accntId,
      accountNoAlt: latest.accountNoAlt,
      accountType: latest.type,
      group: latest.smeType || latest.group,
      serviceRate: latest.modifier,
      usedFor: currentUsedFor,
      status: currentStatus,
      linkedAccountNos,
    };

    for (const nk of linkedNormSet) {
      accountLookupMap.set(nk, lookupEntry);
    }
  }
  masterAccounts.sort((a, b) => a.accntId.localeCompare(b.accntId, undefined, { numeric: true }));

  // Parse IR_SiteSub (Col A = Request ID, Col H = Site, Col I = Biller, Col J = Account Number, Col N = Submitted At)
  if (irSiteSubTab && irSiteSubTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(irSiteSubTab.headers);
    for (const row of irSiteSubTab.rows) {
      const reqId = getCellByAliases(row, hIdx, ['Request ID']) || (row.values[0] || '').trim();
      const site = getCellByAliases(row, hIdx, ['Site', 'SiteCode']) || (row.values[7] || '').trim();
      const biller =
        getCellByAliases(row, hIdx, ['Biller', 'Payee']) || (row.values[8] || '').trim();
      const composite =
        getCellByAliases(row, hIdx, ['Account Number', 'AccountNo']) ||
        (row.values[9] || '').trim();
      const submittedAtRaw =
        getCellByAliases(row, hIdx, ['Submitted At', 'Date Submitted', 'Submitted Date', 'Submitted']) ||
        (row.values[13] || '').trim();
      const dateSubmitted = isNotOnBillOrBlank(submittedAtRaw)
        ? ''
        : parseSheetDateToIso(submittedAtRaw) || submittedAtRaw;
      const baseAcc = extractBaseAccountNo(composite);
      const developer = site ? siteDeveloperMap.get(site.toLowerCase()) || '' : '';

      if (reqId) {
        const reqKey = reqId.trim().toLowerCase();
        const prev = requestIdBillerMap.get(reqKey);
        requestIdBillerMap.set(reqKey, {
          payee: biller || prev?.payee || '',
          site: site || prev?.site || '',
          developer: developer || prev?.developer || '',
          dateSubmitted: dateSubmitted || prev?.dateSubmitted || '',
        });
      }
      if (baseAcc && !accountLookupMap.has(normalizeAccountKey(baseAcc))) {
        accountLookupMap.set(normalizeAccountKey(baseAcc), {
          accountNo: baseAcc,
          compositeAccount: composite || baseAcc,
          site,
          payee: biller,
          developer,
        });
      }
    }
  }

  // 6. Parse SOA tab (header-mapped so adding Payee in any column never shifts other fields)
  const soaHeaders =
    soaTab && soaTab.headers.length > 0 ? soaTab.headers : Array.from(SOA_SHEET_HEADERS);
  const soaAll: SoaRecord[] = [];
  const encodedSoaByRequestId = new Map<string, string>();

  // Index Migrated_Bills_2026 rows so promoted MIG-* SOAs backfill Payee, Site, Developer & Date Submitted
  const migratedByRowIndex = new Map<number, MigratedBillRecord>();
  const migratedBySoaId = new Map<string, MigratedBillRecord>();
  const migratedByPeriodAcc = new Map<string, MigratedBillRecord>();
  for (const m of migratedAll) {
    migratedByRowIndex.set(m.rowIndex, m);
    const stampedMatch = (m.migrationNotes || '').match(/SOA\s+([A-Z0-9_-]+)/i);
    if (stampedMatch && stampedMatch[1]) {
      migratedBySoaId.set(stampedMatch[1].trim().toLowerCase(), m);
    }
    const pKey = `${normalizeAccountKey(m.accountNo)}|${normalizeYearValue(m.year)}|${normalizeMonthName(m.month).toLowerCase()}`;
    if (pKey && !migratedByPeriodAcc.has(pKey)) {
      migratedByPeriodAcc.set(pKey, m);
    }
  }

  // Index Paid/Liquidated primary Online_Payment rows by (equivAccountKey|year|month) so older
  // stacked/consolidated SOAs automatically inherit Paid Online, RFP Processing, and Paid & Liquidated
  // status from the latest SOA they were consolidated into.
  const primaryOnlineByAccPeriod = new Map<string, OnlinePaymentRecord>();
  const coveredParentOnlineByAccPeriod = new Map<string, OnlinePaymentRecord>();
  const rfpByAccPeriod = new Map<string, RfpRecord>();
  for (const r of rfpAll) {
    if (r.isCancelled) continue;
    const accN = normalizeAccountKey(r.accountNo);
    const yrN = normalizeYearValue(r.year);
    const moN = normalizeMonthName(r.month).toLowerCase();
    if (!accN || !yrN || !moN) continue;
    const equivs = accountEquivalenceMap.get(accN) || new Set([accN]);
    for (const eq of equivs) {
      const k = `${eq}|${yrN}|${moN}`;
      if (!rfpByAccPeriod.has(k)) rfpByAccPeriod.set(k, r);
    }
  }
  for (const op of onlinePaymentRows) {
    if (isMovedToChequeStatus(op.status)) continue;
    if (isConsolidatedOnlinePaymentStatus(op.status)) continue;
    const accN = normalizeAccountKey(op.accountNo);
    const yrN = normalizeYearValue(op.year);
    const moN = normalizeMonthName(op.month).toLowerCase();
    if (!accN) continue;
    const equivs = accountEquivalenceMap.get(accN) || new Set([accN]);
    const opHasRfp = Boolean(
      (op.soaId && rfpSoaIdMap.has(op.soaId.trim().toLowerCase())) ||
        (yrN && moN && rfpByAccPeriod.has(`${accN}|${yrN}|${moN}`))
    );
    const opIsPaidOrLinked = isOnlinePaymentRecordPaid(op) || opHasRfp;

    if (yrN && moN) {
      for (const eq of equivs) {
        const k = `${eq}|${yrN}|${moN}`;
        const prev = primaryOnlineByAccPeriod.get(k);
        if (!prev || opIsPaidOrLinked) {
          primaryOnlineByAccPeriod.set(k, op);
        }
      }
    }
    if (opIsPaidOrLinked && op.cells?.CoveredPeriods) {
      for (const cp of parseCoveredPeriodsList(op.cells.CoveredPeriods)) {
        const cpKeyPart = `${cp.year}|${cp.month.toLowerCase()}`;
        for (const eq of equivs) {
          coveredParentOnlineByAccPeriod.set(`${eq}|${cpKeyPart}`, op);
        }
      }
    }
  }

  if (soaTab && soaTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(soaTab.headers);
    const hasHeaders = hIdx.size > 0;
    const pos = (row: RawSheetRow, idx: number) => (hasHeaders ? '' : (row.values[idx] || '').trim());

    for (const row of soaTab.rows) {
      const soaId = getCellByAliases(row, hIdx, ['SOA ID', 'SOA_ID']) || pos(row, 0);
      const type = getCellByAliases(row, hIdx, ['Type', 'Transaction Type']) || pos(row, 1);
      const year = normalizeYearValue(getCellByAliases(row, hIdx, ['Year']) || pos(row, 2));
      const month = normalizeMonthName(getCellByAliases(row, hIdx, ['Month']) || pos(row, 3));
      const accountNo =
        getCellByAliases(row, hIdx, ['Account No', 'Account_No', 'AccountNo']) || pos(row, 4);
      const explicitPayee = getCellByAliases(row, hIdx, ['Payee', 'Biller', 'Utility', 'Provider']);
      const explicitSite = getCellByAliases(row, hIdx, ['Site', 'Site Code', 'SiteCode']);
      const explicitDateSubmittedRaw = getCellByAliases(row, hIdx, [
        'Date Submitted',
        'Submitted At',
        'Submitted Date',
        'Submitted',
      ]);
      const explicitDateCreatedRaw = getCellByAliases(row, hIdx, [
        'Date Created',
        'Created At',
        'Created Date',
        'Date Encoded',
        'Encoded Date',
      ]);
      const link = getCellByAliases(row, hIdx, ['Link', 'Drive Folder Link'], true) || pos(row, 5);
      const developer = getCellByAliases(row, hIdx, ['Developer']) || pos(row, 6);
      const fromRaw = getCellByAliases(row, hIdx, ['From', 'Cycle From']) || pos(row, 7);
      const toRaw = getCellByAliases(row, hIdx, ['To', 'Cycle To']) || pos(row, 8);
      const dueDateRaw = getCellByAliases(row, hIdx, ['Due Date']) || pos(row, 9);
      const graceRaw = getCellByAliases(row, hIdx, ['Grace Period']) || pos(row, 10);
      const consumption = getCellByAliases(row, hIdx, ['Consumption']) || pos(row, 11);
      const arrear = parseMoneyString(
        getCellByAliases(row, hIdx, ['Arrear', 'Arrears']) || pos(row, 12)
      );
      const currentDue = parseMoneyString(
        getCellByAliases(row, hIdx, ['Current Due', 'Current Amount']) || pos(row, 13)
      );
      const amountBeforeDue = parseMoneyString(
        getCellByAliases(row, hIdx, ['Amount Before Due']) || pos(row, 14)
      );
      const totalDue = parseMoneyString(
        getCellByAliases(row, hIdx, ['Total Due', 'Total Amount']) || pos(row, 15)
      );

      if (!soaId && !accountNo && !totalDue) continue;

      const isCancelled = isCancelledSoaType(type);
      const contestStatusRaw = getCellByAliases(row, hIdx, ['Contest Status', 'Contested']);
      const contestReason = getCellByAliases(row, hIdx, ['Contest Reason', 'Contest Remarks']);
      const contestedDateRaw = getCellByAliases(row, hIdx, ['Contested Date', 'Contest Date']);
      const contestedBy = getCellByAliases(row, hIdx, ['Contested By']);
      const isContested = contestStatusRaw.trim().toLowerCase() === 'contested';

      const deferStatusRaw = getCellByAliases(row, hIdx, ['Defer Status', 'Hold Status', 'Deferred']);
      const deferUntilDateRaw = getCellByAliases(row, hIdx, ['Defer Until Date', 'Hold Until Date', 'Defer Until']);
      const deferReason = getCellByAliases(row, hIdx, ['Defer Reason', 'Hold Reason']);
      const deferredDateRaw = getCellByAliases(row, hIdx, ['Deferred Date', 'Hold Date']);
      const deferredBy = getCellByAliases(row, hIdx, ['Deferred By', 'Held By']);
      const deferUntilDateIso = parseSheetDateToIso(deferUntilDateRaw) || deferUntilDateRaw.trim();
      const isDeferred = /^deferred|on\s*hold/i.test(deferStatusRaw.trim());
      const todayIsoForDefer = todaySheetDate();
      const isDeferredMatured = Boolean(
        isDeferred &&
          /^\d{4}-\d{2}-\d{2}$/.test(deferUntilDateIso) &&
          todayIsoForDefer >= deferUntilDateIso
      );
      const isDeferredActive = Boolean(isDeferred && !isDeferredMatured);

      const lossStatusRaw = getCellByAliases(row, hIdx, ['Loss Status', 'Is Loss']);
      const lossDateRaw = getCellByAliases(row, hIdx, ['Loss Date']);
      const lossReason = getCellByAliases(row, hIdx, ['Loss Reason']);
      const lossSourceFund = getCellByAliases(row, hIdx, ['Loss Source Fund', 'Source Fund']);
      const lossBy = getCellByAliases(row, hIdx, ['Loss By']);
      const isLoss = /^loss|tagged\s*as\s*loss/i.test(lossStatusRaw.trim()) && !isCancelled;
      const lossDateIso = parseSheetDateToIso(lossDateRaw) || lossDateRaw.trim();

      const isOneOffRaw = getCellByAliases(row, hIdx, [SOA_ONE_OFF_HEADER, 'One-Off', 'One Off', 'IsOneOff']);
      const isOneOff = /^(yes|true|1|y|one-?off)$/i.test(isOneOffRaw.trim());
      const treatmentInfo = classifySoaBillingTreatment({
        type,
        arrear,
        currentDue,
        totalDue,
        isCancelled,
      });
      const comboKey = buildDuplicateKey(accountNo, year, month, type);

      const matchedRfpRec =
        (soaId ? rfpSoaIdMap.get(soaId.trim().toLowerCase()) : undefined) ||
        (comboKey ? rfpComboMap.get(comboKey) : undefined) ||
        null;

      const matchedRfpRef = matchedRfpRec
        ? matchedRfpRec.rfpNo || matchedRfpRec.requestId || `RFP Row #${matchedRfpRec.rowIndex}`
        : null;

      const matchedOnlineRec =
        (soaId ? onlinePaymentBySoaId.get(soaId.trim().toLowerCase()) : undefined) ||
        (comboKey ? onlinePaymentByCombo.get(comboKey) : undefined) ||
        null;

      // Resolve consolidated parent Online_Payment & parent RFP when this SOA is an older month
      // stacked into a newer month's online payment (either via `Consolidated into <Month Year>`
      // or via the latest row's `CoveredPeriods` list).
      const accNormForParent = normalizeAccountKey(accountNo);
      const soaPeriodKey =
        accNormForParent && year && month
          ? `${accNormForParent}|${year}|${month.toLowerCase()}`
          : '';
      let consolidatedParentOp: OnlinePaymentRecord | null = null;
      if (matchedOnlineRec && isConsolidatedOnlinePaymentStatus(matchedOnlineRec.status)) {
        const target = parseConsolidatedTargetPeriod(matchedOnlineRec.status);
        if (target && accNormForParent) {
          consolidatedParentOp =
            primaryOnlineByAccPeriod.get(
              `${accNormForParent}|${target.year}|${target.month.toLowerCase()}`
            ) || null;
        }
      }
      if (!consolidatedParentOp && !matchedRfpRec && soaPeriodKey) {
        const covParent = coveredParentOnlineByAccPeriod.get(soaPeriodKey) || null;
        if (
          covParent &&
          (!matchedOnlineRec || covParent.rowIndex !== matchedOnlineRec.rowIndex) &&
          !(
            normalizeYearValue(covParent.year) === year &&
            normalizeMonthName(covParent.month).toLowerCase() === month.toLowerCase()
          )
        ) {
          consolidatedParentOp = covParent;
        }
      }

      const consolidatedParentRfp: RfpRecord | null = (() => {
        if (!consolidatedParentOp) return null;
        const pIdLow = (consolidatedParentOp.soaId || '').trim().toLowerCase();
        if (pIdLow && rfpSoaIdMap.has(pIdLow)) return rfpSoaIdMap.get(pIdLow) || null;
        const pAccN = normalizeAccountKey(consolidatedParentOp.accountNo);
        const pYr = normalizeYearValue(consolidatedParentOp.year);
        const pMo = normalizeMonthName(consolidatedParentOp.month).toLowerCase();
        if (pAccN && pYr && pMo) {
          return rfpByAccPeriod.get(`${pAccN}|${pYr}|${pMo}`) || null;
        }
        return null;
      })();

      const effectiveMatchedRfpRec = matchedRfpRec || consolidatedParentRfp;
      const effectiveMatchedRfpRef = effectiveMatchedRfpRec
        ? effectiveMatchedRfpRec.rfpNo ||
          effectiveMatchedRfpRec.requestId ||
          `RFP Row #${effectiveMatchedRfpRec.rowIndex}`
        : matchedRfpRef;

      const isOnlineDeskFeeSoa = /^soa-fee-/i.test((soaId || '').trim());
      const feeParentOp: OnlinePaymentRecord | null =
        isOnlineDeskFeeSoa && !matchedOnlineRec && !consolidatedParentOp && soaPeriodKey
          ? primaryOnlineByAccPeriod.get(soaPeriodKey) || null
          : null;

      const isConsolidatedChild = Boolean(
        (matchedOnlineRec && isConsolidatedOnlinePaymentStatus(matchedOnlineRec.status)) ||
          consolidatedParentOp
      );
      const isInOnlinePayment = Boolean(
        matchedOnlineRec || consolidatedParentOp || isOnlineDeskFeeSoa
      );
      const onlinePaymentStatus =
        matchedOnlineRec?.status ||
        (consolidatedParentOp
          ? `Paid Online (Consolidated into ${normalizeMonthName(consolidatedParentOp.month)} ${normalizeYearValue(consolidatedParentOp.year)})`
          : isOnlineDeskFeeSoa
          ? feeParentOp?.status || 'Paid Online (Add-On Fee)'
          : '');

      // Compute full end-to-end SOA Lifecycle Status (including auto-closed Advance / Credit / Zero Bill)
      let lifecycleStatus: SoaLifecycleStatus = resolveUnlinkedSoaLifecycleStatus(
        isCancelled,
        treatmentInfo
      );
      if (isCancelled) {
        lifecycleStatus = 'Cancelled';
      } else if (isContested && !effectiveMatchedRfpRec) {
        lifecycleStatus = 'Contested';
      } else if (
        isDeferredActive &&
        !effectiveMatchedRfpRec &&
        !(matchedOnlineRec && isOnlinePaymentRecordPaidOrConsolidated(matchedOnlineRec)) &&
        !consolidatedParentOp
      ) {
        lifecycleStatus = 'Deferred (Next Cycle)';
      } else if (effectiveMatchedRfpRec) {
        const matchedRfpOrs = effectiveMatchedRfpRec.rfpNo
          ? getCvOrForRfp(cvOrByRfpNo, effectiveMatchedRfpRec.developer, effectiveMatchedRfpRec.rfpNo)
          : [];
        const rfpStatusLow = effectiveMatchedRfpRec.rfpStatus.toLowerCase();
        if (effectiveMatchedRfpRec.isOnlineLiquidation) {
          if (effectiveMatchedRfpRec.cvNumber || rfpStatusLow.includes('liquidat')) {
            lifecycleStatus = 'Paid & Liquidated';
          } else {
            lifecycleStatus = 'RFP Processing';
          }
        } else if (
          matchedRfpOrs.length > 0 ||
          rfpStatusLow === 'paid' ||
          rfpStatusLow.includes('paid') ||
          (effectiveMatchedRfpRec.cvNumber && effectiveMatchedRfpRec.paymentDate)
        ) {
          lifecycleStatus = 'Paid';
        } else if (
          effectiveMatchedRfpRec.cvNumber ||
          rfpStatusLow.includes('cheque') ||
          rfpStatusLow.includes('check')
        ) {
          lifecycleStatus = 'Cheque Released';
        } else {
          lifecycleStatus = 'RFP Processing';
        }
      } else if (isInOnlinePayment) {
        const opRecMatch = matchedOnlineRec || (soaId ? onlinePaymentBySoaId.get(soaId.trim().toLowerCase()) : undefined);
        lifecycleStatus = isConsolidatedChild
          ? 'Paid Online (For Liquidation)'
          : opRecMatch
          ? isOnlinePaymentRecordPaidOrConsolidated(opRecMatch)
            ? 'Paid Online (For Liquidation)'
            : 'Queued Online'
          : isPaidOnlineStatus(onlinePaymentStatus) && !isMigratedSoaId(soaId)
          ? 'Paid Online (For Liquidation)'
          : 'Queued Online';
      }

      const reqMatch = soaId ? requestIdBillerMap.get(soaId.trim().toLowerCase()) : undefined;
      const migRowNumMatch = /^MIG-\d{4}-R(\d+)$/i.exec((soaId || '').trim());
      const migMatch =
        (soaId ? migratedBySoaId.get(soaId.trim().toLowerCase()) : undefined) ||
        (migRowNumMatch ? migratedByRowIndex.get(Number(migRowNumMatch[1])) : undefined) ||
        migratedByPeriodAcc.get(
          `${normalizeAccountKey(accountNo)}|${normalizeYearValue(year)}|${normalizeMonthName(month).toLowerCase()}`
        );
      const lookupEntry = accountLookupMap.get(normalizeAccountKey(accountNo));
      const inferredCompositeSite = accountNo.includes('_')
        ? (accountNo.split('_')[1] || '').trim()
        : '';
      const inferredCompositeBiller = accountNo.includes('_')
        ? accountNo.split('_').slice(2).join('_').trim()
        : '';
      const resolvedPayee =
        explicitPayee ||
        reqMatch?.payee ||
        migMatch?.biller ||
        matchedOnlineRec?.payee ||
        lookupEntry?.payee ||
        inferredCompositeBiller;
      const resolvedSite =
        explicitSite ||
        reqMatch?.site ||
        migMatch?.site ||
        lookupEntry?.site ||
        inferredCompositeSite;
      const resolvedDeveloper =
        developer ||
        migMatch?.developer ||
        matchedOnlineRec?.developer ||
        lookupEntry?.developer ||
        '';
      const migSubmittedIso = migMatch?.dateSubmitted
        ? parseSheetDateToIso(migMatch.dateSubmitted) || migMatch.dateSubmitted
        : '';
      const resolvedDateSubmitted = isNotOnBillOrBlank(explicitDateSubmittedRaw)
        ? reqMatch?.dateSubmitted || migSubmittedIso || ''
        : parseSheetDateToIso(explicitDateSubmittedRaw) ||
          explicitDateSubmittedRaw ||
          reqMatch?.dateSubmitted ||
          migSubmittedIso ||
          '';
      const idDateMatch = /(?:^|[-_])(20\d{2})(\d{2})(\d{2})(?:[-_]|$)/.exec((soaId || '').trim());
      const idExtractedIso =
        idDateMatch &&
        Number(idDateMatch[2]) >= 1 &&
        Number(idDateMatch[2]) <= 12 &&
        Number(idDateMatch[3]) >= 1 &&
        Number(idDateMatch[3]) <= 31
          ? `${idDateMatch[1]}-${idDateMatch[2]}-${idDateMatch[3]}`
          : '';
      const resolvedDateCreated =
        (!isNotOnBillOrBlank(explicitDateCreatedRaw)
          ? parseSheetDateToIso(explicitDateCreatedRaw) || explicitDateCreatedRaw
          : '') ||
        parseSheetDateToIso(resolvedDateSubmitted) ||
        resolvedDateSubmitted ||
        idExtractedIso;

      const wasMovedToCheque =
        !isInOnlinePayment &&
        Boolean(
          (soaId && movedToChequeSoaIds.has(soaId.trim().toLowerCase())) ||
            (comboKey && movedToChequeCombos.has(comboKey))
        );

      const record: SoaRecord = {
        rowIndex: row.rowIndex,
        soaId,
        type,
        year,
        month,
        accountNo,
        payee: resolvedPayee,
        site: resolvedSite,
        dateSubmitted: resolvedDateSubmitted,
        dateCreated: resolvedDateCreated,
        link,
        developer: resolvedDeveloper,
        from: parseSheetDateToIso(fromRaw) || fromRaw,
        to: parseSheetDateToIso(toRaw) || toRaw,
        dueDate: parseSheetDateToIso(dueDateRaw) || dueDateRaw,
        gracePeriod: parseSheetDateToIso(graceRaw) || graceRaw,
        consumption,
        arrear,
        currentDue,
        amountBeforeDue,
        totalDue,
        recommendedPayType: wasMovedToCheque
          ? 'Cheque'
          : lookupRecommendedPayMethod(resolvedPayee, recommendedPayMethodMap),
        isCancelled,
        hasRfp: Boolean(effectiveMatchedRfpRef),
        matchedRfpRef: effectiveMatchedRfpRef,
        matchedCvNo: effectiveMatchedRfpRec?.cvNumber || null,
        isInOnlinePayment,
        onlinePaymentStatus,
        lifecycleStatus,
        billingTreatment: treatmentInfo.treatment,
        requiresDisbursement: treatmentInfo.requiresDisbursement,
        advanceDepositAmount: treatmentInfo.advanceDepositAmount,
        advanceApplied: treatmentInfo.advanceApplied,
        creditRemaining: treatmentInfo.creditRemaining,
        isContested,
        contestReason: contestReason || undefined,
        contestedDate: parseSheetDateToIso(contestedDateRaw) || contestedDateRaw || undefined,
        contestedBy: contestedBy || undefined,
        isDeferred: isDeferred || undefined,
        isDeferredActive: isDeferredActive || undefined,
        isDeferredMatured: isDeferredMatured || undefined,
        deferUntilDate: deferUntilDateIso || undefined,
        deferReason: deferReason || undefined,
        deferredDate: parseSheetDateToIso(deferredDateRaw) || deferredDateRaw || undefined,
        deferredBy: deferredBy || undefined,
        isLoss: isLoss || undefined,
        lossDate: lossDateIso || undefined,
        lossReason: lossReason || undefined,
        lossSourceFund: lossSourceFund || undefined,
        lossBy: lossBy || undefined,
        isOneOff: isOneOff || undefined,
      };

      soaAll.push(record);

      // Active (non-cancelled) SOAs participate in duplicate detection & mark For_Process items encoded
      if (!isCancelled) {
        if (soaId) {
          encodedSoaByRequestId.set(soaId.trim().toLowerCase(), soaId);
        }
        if (comboKey) {
          addDuplicateToIndex(duplicateIndex, comboKey, {
            source: 'SOA',
            referenceId: soaId || `SOA Row #${row.rowIndex}`,
            rowIndex: row.rowIndex,
            accountNo: extractBaseAccountNo(accountNo),
            year,
            month,
            type,
          });
        }
      }
    }
  }

  // 7. Parse For_Process tab (read-only QUERY-generated tab, A:S with Col D = Submitted At, Col E = Bill Month & Col F = Bill Year)
  const forProcessAll: ForProcessItem[] = [];
  const forProcessMetaByReqId = new Map<
    string,
    { payee: string; site: string; developer: string; dateSubmitted: string }
  >();
  const defaultTransactionType = transactionTypes[0] || 'Bills';

  if (forProcessTab && forProcessTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(forProcessTab.headers);
    const hasHeaders = hIdx.size > 0;
    const pos = (row: RawSheetRow, idx: number) => (hasHeaders ? '' : (row.values[idx] || '').trim());

    for (const row of forProcessTab.rows) {
      const requestId = getCellByAliases(row, hIdx, ['Request ID']) || pos(row, 0);
      const compositeAccount = getCellByAliases(row, hIdx, ['Account Number']) || pos(row, 1);
      const driveLink =
        getCellByAliases(row, hIdx, ['Drive Folder Link', 'Link'], true) || pos(row, 2);

      // Col D (index 3) = Submitted At; Col E (index 4) = Bill Month, Col F (index 5) = Bill Year
      const rawSubmittedAt = getCellByAliasesOrIndex(
        row,
        hIdx,
        ['Submitted At', 'Date Submitted', 'Submitted Date', 'Submitted'],
        3
      );
      const dateSubmitted = isNotOnBillOrBlank(rawSubmittedAt)
        ? ''
        : parseSheetDateToIso(rawSubmittedAt) || rawSubmittedAt;
      const rawBillMonth = getCellByAliasesOrIndex(
        row,
        hIdx,
        ['Bill Month', 'Billing Month', 'BillMonth', 'Month'],
        4
      );
      const rawBillYear = getCellByAliasesOrIndex(
        row,
        hIdx,
        ['Bill Year', 'Billing Year', 'BillYear', 'Year'],
        5
      );

      // Header-mapped reads dynamically track For_Process A:S (Col D = Submitted At, Col E = Bill Month, Col F = Bill Year, Col G = AccountNo, Col H..S = Site..Amount Before Due)
      const accountNo =
        getCellByAliases(row, hIdx, ['AccountNo', 'Account No', 'Account_No']) ||
        pos(row, 6) ||
        extractBaseAccountNo(compositeAccount);
      const site = getCellByAliases(row, hIdx, ['Site', 'Site Code']) || pos(row, 7);
      const payee =
        getCellByAliases(row, hIdx, ['Payee', 'Biller', 'Utility', 'Provider']) || pos(row, 8);
      const developer =
        getCellByAliases(row, hIdx, ['Developer']) ||
        pos(row, 9) ||
        (site ? siteDeveloperMap.get(site.toLowerCase()) || '' : '');

      if (!requestId && !accountNo && !compositeAccount) continue;

      const rawCycleFrom = getCellByAliases(row, hIdx, ['Cycle From', 'From']) || pos(row, 10);
      const rawCycleTo = getCellByAliases(row, hIdx, ['Cycle To', 'To']) || pos(row, 11);
      const rawAiDueDate = getCellByAliases(row, hIdx, ['AI Due Date', 'Due Date']) || pos(row, 12);
      const rawGracePeriod = getCellByAliases(row, hIdx, ['Grace Period']) || pos(row, 13);
      const rawConsumption = getCellByAliases(row, hIdx, ['Consumption']) || pos(row, 14);
      const rawArrears = getCellByAliases(row, hIdx, ['Arrears', 'Arrear']) || pos(row, 15);
      const rawCurrentAmount =
        getCellByAliases(row, hIdx, ['Current Amount', 'Current Due']) || pos(row, 16);
      const rawTotalAmount =
        getCellByAliases(row, hIdx, ['Total Amount', 'Total Due']) || pos(row, 17);
      const rawAmountBeforeDue =
        getCellByAliases(row, hIdx, ['Amount Before Due', 'Before Due']) || pos(row, 18);

      const unreadableFields: string[] = [];
      if (isUnreadableText(rawBillMonth)) unreadableFields.push('Month');
      if (isUnreadableText(rawBillYear)) unreadableFields.push('Year');
      if (isUnreadableText(rawCycleFrom)) unreadableFields.push('From');
      if (isUnreadableText(rawCycleTo)) unreadableFields.push('To');
      if (isUnreadableText(rawAiDueDate)) unreadableFields.push('Due Date');
      if (isUnreadableText(rawGracePeriod)) unreadableFields.push('Grace Period');
      if (isUnreadableText(rawConsumption)) unreadableFields.push('Consumption');
      if (isUnreadableText(rawArrears)) unreadableFields.push('Arrear');
      if (isUnreadableText(rawCurrentAmount)) unreadableFields.push('Current Due');
      if (isUnreadableText(rawTotalAmount)) unreadableFields.push('Total Due');
      if (isUnreadableText(rawAmountBeforeDue)) unreadableFields.push('Amount Before Due');

      // Prefill values: UNREADABLE and NOT ON BILL remain strictly blank ("")
      const prefillFrom = parseSheetDateToIso(rawCycleFrom);
      const prefillTo = parseSheetDateToIso(rawCycleTo);
      const prefillDueDate = parseSheetDateToIso(rawAiDueDate);
      const prefillGracePeriod = parseSheetDateToIso(rawGracePeriod);
      const prefillConsumption = isNotOnBillOrBlank(rawConsumption) ? '' : rawConsumption;
      const prefillArrear = parseMoneyString(rawArrears);
      const prefillCurrentDue = parseMoneyString(rawCurrentAmount);
      const rawPrefillBeforeDue = parseMoneyString(rawAmountBeforeDue);
      const rawPrefillTotalDue = parseMoneyString(rawTotalAmount);

      // Single-source-of-truth reconciliation between AI-read totals and computed current-month total:
      // - Positive arrears belong to a separate prior-month SOA and are EXCLUDED from Total Due & Before Due.
      // - Negative arrears (advance/overpayment credits) reduce the computed base.
      // - Valid Case 1 (Early-Pay Discount) and Case 2 (After-Due Penalty) are preserved without false conflicts.
      // - Whenever AI-read Total Amount disagrees with the computed formula, form Total Due defaults to the
      //   authoritative computed total while `rawTotalAmount` + `hasMathWarning` surface the conflict for 1-click resolution.
      const arrNum = parseMoneyNumber(prefillArrear) ?? 0;
      const curNum = parseMoneyNumber(prefillCurrentDue);
      const rawBeforeNum = parseMoneyNumber(rawPrefillBeforeDue);
      const rawTotNum = parseMoneyNumber(rawPrefillTotalDue);
      const baseNet =
        curNum !== null ? Number((curNum + (arrNum < -0.005 ? arrNum : 0)).toFixed(2)) : null;

      let prefillAmountBeforeDue = rawPrefillBeforeDue;
      let prefillTotalDue = rawPrefillTotalDue;
      let hasMathWarning = false;

      if (curNum !== null && baseNet !== null) {
        if (arrNum > 0.005) {
          const sumWithArrear = Number((curNum + arrNum).toFixed(2));
          const isCase2WithArrear =
            rawBeforeNum !== null &&
            Math.abs(rawBeforeNum - sumWithArrear) <= 0.05 &&
            rawTotNum !== null &&
            rawTotNum > rawBeforeNum + 0.05;
          const isCase2CurrentOnly =
            rawBeforeNum !== null &&
            Math.abs(rawBeforeNum - curNum) <= 0.05 &&
            rawTotNum !== null &&
            rawTotNum > rawBeforeNum + 0.05;
          const isCase1WithArrear =
            rawBeforeNum !== null &&
            rawTotNum !== null &&
            Math.abs(rawTotNum - sumWithArrear) <= 0.05 &&
            rawBeforeNum < rawTotNum - 0.05 &&
            rawBeforeNum > arrNum + 0.005;
          const isCase1CurrentOnly =
            rawBeforeNum !== null &&
            rawBeforeNum > 0.005 &&
            rawBeforeNum < curNum - 0.05;

          if (isCase2WithArrear && rawBeforeNum !== null && rawTotNum !== null) {
            const penalty = Number((rawTotNum - rawBeforeNum).toFixed(2));
            prefillAmountBeforeDue = curNum.toFixed(2);
            prefillTotalDue = (curNum + penalty).toFixed(2);
          } else if (isCase2CurrentOnly && rawBeforeNum !== null && rawTotNum !== null) {
            prefillAmountBeforeDue = rawBeforeNum.toFixed(2);
            prefillTotalDue = rawTotNum.toFixed(2);
          } else if (isCase1WithArrear && rawBeforeNum !== null && rawTotNum !== null) {
            const discount = Number((rawTotNum - rawBeforeNum).toFixed(2));
            prefillAmountBeforeDue = Math.max(0, curNum - discount).toFixed(2);
            prefillTotalDue = curNum.toFixed(2);
          } else if (isCase1CurrentOnly && rawBeforeNum !== null) {
            prefillAmountBeforeDue = rawBeforeNum.toFixed(2);
            prefillTotalDue = curNum.toFixed(2);
          } else {
            // Strip arrear-inflated Amount Before Due so Before Due never exceeds current-only Total Due
            prefillAmountBeforeDue =
              rawBeforeNum !== null && rawBeforeNum > curNum + 0.05 ? '' : rawPrefillBeforeDue;
            prefillTotalDue = curNum.toFixed(2);
          }

          if (rawTotNum !== null) {
            const matchesSumOrCurrent =
              Math.abs(rawTotNum - sumWithArrear) <= 0.05 ||
              Math.abs(rawTotNum - curNum) <= 0.05;
            hasMathWarning =
              !matchesSumOrCurrent && !isCase2WithArrear && !isCase2CurrentOnly;
          }
        } else {
          const isCase2AfterDue =
            rawBeforeNum !== null &&
            rawBeforeNum > 0.005 &&
            rawBeforeNum <= baseNet + 0.05 &&
            rawTotNum !== null &&
            rawTotNum > baseNet + 0.05;

          prefillAmountBeforeDue = rawPrefillBeforeDue;
          prefillTotalDue =
            isCase2AfterDue && rawTotNum !== null ? rawTotNum.toFixed(2) : baseNet.toFixed(2);

          if (rawTotNum !== null) {
            const matchesBase = Math.abs(rawTotNum - baseNet) <= 0.05;
            const matchesDiscountedBefore =
              rawBeforeNum !== null &&
              rawBeforeNum > 0.005 &&
              rawBeforeNum < baseNet - 0.05 &&
              Math.abs(rawTotNum - rawBeforeNum) <= 0.05;
            hasMathWarning = !matchesBase && !isCase2AfterDue && !matchesDiscountedBefore;
          }
        }
      }

      // Authoritative Bill Month (Col E) and Bill Year (Col F); leave blank if explicitly UNREADABLE,
      // and fall back to date/Request ID inference only when Bill Month/Year cell is empty.
      const fallbackPeriod = inferPeriodFromForProcess(
        requestId,
        prefillTo,
        prefillDueDate,
        prefillFrom
      );
      const parsedBillMonth = parseBillMonthValue(rawBillMonth);
      const parsedBillYear = parseBillYearValue(rawBillYear);

      const inferredMonth = isUnreadableText(rawBillMonth)
        ? ''
        : parsedBillMonth || fallbackPeriod.month;
      const inferredYear = isUnreadableText(rawBillYear)
        ? ''
        : parsedBillYear || fallbackPeriod.year;
      const inferredType = defaultTransactionType;

      // Cross-sheet checks
      const alreadyEncodedSoaId = requestId
        ? encodedSoaByRequestId.get(requestId.trim().toLowerCase()) || null
        : null;

      const dupKey = buildDuplicateKey(accountNo, inferredYear, inferredMonth, inferredType);
      const rawMatches = dupKey ? duplicateIndex.get(dupKey) || [] : [];
      const duplicateMatches = rawMatches.filter(
        (m) =>
          !(
            m.source === 'SOA' &&
            alreadyEncodedSoaId &&
            m.referenceId.trim().toLowerCase() === alreadyEncodedSoaId.trim().toLowerCase()
          )
      );

      // Register account for manual SOA autocomplete & enrich SOA payee
      if (accountNo && !accountLookupMap.has(normalizeAccountKey(accountNo))) {
        accountLookupMap.set(normalizeAccountKey(accountNo), {
          accountNo,
          compositeAccount: compositeAccount || accountNo,
          site,
          payee,
          developer,
        });
      }

      if (requestId) {
        forProcessMetaByReqId.set(requestId.trim().toLowerCase(), {
          payee,
          site,
          developer,
          dateSubmitted,
        });
      }

      forProcessAll.push({
        rowIndex: row.rowIndex,
        requestId,
        compositeAccount,
        driveLink,
        accountNo,
        site,
        payee,
        developer,
        recommendedPayType: lookupRecommendedPayMethod(payee, recommendedPayMethodMap),
        rawSubmittedAt,
        dateSubmitted,
        rawBillMonth,
        rawBillYear,
        rawCycleFrom,
        rawCycleTo,
        rawAiDueDate,
        rawGracePeriod,
        rawConsumption,
        rawArrears,
        rawCurrentAmount,
        rawTotalAmount,
        rawAmountBeforeDue,
        prefillFrom,
        prefillTo,
        prefillDueDate,
        prefillGracePeriod,
        prefillConsumption,
        prefillArrear,
        prefillCurrentDue,
        prefillAmountBeforeDue,
        prefillTotalDue,
        inferredYear,
        inferredMonth,
        inferredType,
        unreadableFields,
        hasMathWarning,
        alreadyEncodedSoaId,
        duplicateMatches,
      });
    }
  }

  // Backfill SOA payee, site, dateSubmitted & recommendedPayType from For_Process / lookup maps
  for (const soa of soaAll) {
    const fpMeta = soa.soaId ? forProcessMetaByReqId.get(soa.soaId.trim().toLowerCase()) : undefined;
    const found = accountLookupMap.get(normalizeAccountKey(soa.accountNo));
    if (!soa.payee) {
      if (fpMeta?.payee) {
        soa.payee = fpMeta.payee;
      } else if (found?.payee) {
        soa.payee = found.payee;
      }
    }
    if (!soa.site) {
      if (fpMeta?.site) {
        soa.site = fpMeta.site;
      } else if (found?.site) {
        soa.site = found.site;
      }
    }
    if (!soa.dateSubmitted && fpMeta?.dateSubmitted) {
      soa.dateSubmitted = fpMeta.dateSubmitted;
    }
    if (!soa.dateCreated && soa.dateSubmitted) {
      soa.dateCreated = parseSheetDateToIso(soa.dateSubmitted) || soa.dateSubmitted;
    }
    if (!soa.recommendedPayType && soa.payee) {
      soa.recommendedPayType = lookupRecommendedPayMethod(soa.payee, recommendedPayMethodMap);
    }
  }

  // Sort helper: Biller (Payee) ascending -> Developer ascending -> Account No ascending
  const compareTextAsc = (a: string, b: string): number => {
    const normA = (a || '').trim();
    const normB = (b || '').trim();
    if (!normA && !normB) return 0;
    if (!normA) return 1;
    if (!normB) return -1;
    return normA.localeCompare(normB, undefined, { numeric: true, sensitivity: 'base' });
  };

  const sortByBillerThenDeveloper = (
    a: { biller: string; developer: string; accountNo: string },
    b: { biller: string; developer: string; accountNo: string }
  ): number =>
    compareTextAsc(a.biller, b.biller) ||
    compareTextAsc(a.developer, b.developer) ||
    compareTextAsc(a.accountNo, b.accountNo);

  // Partition For_Process into Queue (non-encoded, non-duplicate) vs Duplicates
  const forProcessQueue: ForProcessItem[] = [];
  const forProcessDuplicates: ForProcessItem[] = [];

  for (const item of forProcessAll) {
    if (item.alreadyEncodedSoaId) {
      continue;
    }
    if (item.duplicateMatches.length > 0) {
      forProcessDuplicates.push(item);
    } else {
      forProcessQueue.push(item);
    }
  }

  forProcessQueue.sort((a, b) =>
    sortByBillerThenDeveloper(
      { biller: a.payee, developer: a.developer, accountNo: a.accountNo },
      { biller: b.payee, developer: b.developer, accountNo: b.accountNo }
    )
  );

  forProcessDuplicates.sort((a, b) =>
    sortByBillerThenDeveloper(
      { biller: a.payee, developer: a.developer, accountNo: a.accountNo },
      { biller: b.payee, developer: b.developer, accountNo: b.accountNo }
    )
  );

  // Pane 3: Encoded SOA without RFP_Request, sorted by Biller (Payee) -> Developer
  const soaWithoutRfp = soaAll
    .filter((record) => !record.hasRfp)
    .sort((a, b) =>
      sortByBillerThenDeveloper(
        { biller: a.payee, developer: a.developer, accountNo: a.accountNo },
        { biller: b.payee, developer: b.developer, accountNo: b.accountNo }
      )
    );

  // Compute adaptive billing / due cadence on each MasterAccountRecord from actual submitted bills
  if (masterAccounts.length > 0) {
    const billStatsByNormAcc = new Map<
      string,
      { dueDays: number[]; latestSort: number; latestPeriod: string; count: number }
    >();
    const addBillStat = (accNo: string, dueDateIso: string, year: string, month: string) => {
      const nk = normalizeAccountKey(accNo);
      if (!nk) return;
      const bucket = billStatsByNormAcc.get(nk) || {
        dueDays: [],
        latestSort: 0,
        latestPeriod: '',
        count: 0,
      };
      bucket.count += 1;
      const dm = /^\d{4}-\d{2}-(\d{2})$/.exec((dueDateIso || '').trim());
      if (dm) {
        const day = Number(dm[1]);
        if (day >= 1 && day <= 31) bucket.dueDays.push(day);
      }
      const sortVal = (Number(year) || 0) * 100 + monthIndexFromName(month);
      if (sortVal > bucket.latestSort) {
        bucket.latestSort = sortVal;
        bucket.latestPeriod = [month, year].filter(Boolean).join(' ');
      }
      billStatsByNormAcc.set(nk, bucket);
    };
    for (const s of soaAll) {
      if (!s.isCancelled) addBillStat(s.accountNo, s.dueDate, s.year, s.month);
    }
    for (const m of migratedAll) {
      if (!m.isCancelled && !m.isPromotedToLive) addBillStat(m.accountNo, m.dueDate || '', m.year, m.month);
    }
    for (const fp of forProcessAll) {
      addBillStat(fp.accountNo, fp.prefillDueDate, fp.inferredYear, fp.inferredMonth);
    }

    for (const acc of masterAccounts) {
      const allDueDays: number[] = [];
      let bestSort = 0;
      let bestPeriod = '';
      let totalBills = 0;
      for (const rawNo of acc.linkedAccountNos) {
        const st = billStatsByNormAcc.get(normalizeAccountKey(rawNo));
        if (!st) continue;
        allDueDays.push(...st.dueDays);
        totalBills += st.count;
        if (st.latestSort > bestSort) {
          bestSort = st.latestSort;
          bestPeriod = st.latestPeriod;
        }
      }
      if (allDueDays.length > 0) {
        allDueDays.sort((a, b) => a - b);
        acc.adaptiveDueDay = allDueDays[Math.floor(allDueDays.length / 2)];
      }
      acc.adaptiveLastBillPeriod = bestPeriod;
      acc.adaptiveBillCount = totalBills;
    }
  }

  // Parse Online_Replenishment (A:Q, keyed by Developer-RFPNo)
  const onlineReplenishmentRows: OnlineReplenishmentRecord[] = [];
  if (
    onlineReplenishmentTab &&
    !onlineReplenishmentTab.missing &&
    onlineReplenishmentTab.rows.length > 0
  ) {
    const repIdx = buildHeaderIndex(onlineReplenishmentTab.headers);
    for (const row of onlineReplenishmentTab.rows) {
      const rfpKey =
        getCellByAliases(row, repIdx, ['RfpKey', 'RFP Key', 'CV Helper', 'RFPHelper']) ||
        (row.values[0] || '').trim();
      if (!rfpKey) continue;
      const coveredRaw =
        getCellByAliases(row, repIdx, ['CoveredLines', 'Covered Lines']) ||
        (row.values[5] || '').trim();
      onlineReplenishmentRows.push({
        rowIndex: row.rowIndex,
        rfpKey,
        developer: getCellByAliases(row, repIdx, ['Developer']) || (row.values[1] || '').trim(),
        rfpNo: getCellByAliases(row, repIdx, ['RFP No', 'RFP No.']) || (row.values[2] || '').trim(),
        rfpDate: parseSheetDateToIso(
          getCellByAliases(row, repIdx, ['RFP Date']) || (row.values[3] || '').trim()
        ),
        accountCount:
          Number(getCellByAliases(row, repIdx, ['AccountCount']) || (row.values[4] || '0')) || 0,
        coveredLines: coveredRaw
          ? coveredRaw
              .split('|')
              .map((s) => s.trim())
              .filter(Boolean)
          : [],
        rfpTotalAmount:
          parseMoneyNumber(
            getCellByAliases(row, repIdx, ['RfpTotalAmount']) || (row.values[6] || '')
          ) ?? 0,
        onlinePaidPrincipal:
          parseMoneyNumber(
            getCellByAliases(row, repIdx, ['OnlinePaidPrincipal']) || (row.values[7] || '')
          ) ?? 0,
        onlinePaidFees:
          parseMoneyNumber(
            getCellByAliases(row, repIdx, ['OnlinePaidFees']) || (row.values[8] || '')
          ) ?? 0,
        varianceAmount:
          parseMoneyNumber(
            getCellByAliases(row, repIdx, ['VarianceAmount']) || (row.values[9] || '')
          ) ?? 0,
        checkStatus:
          getCellByAliases(row, repIdx, ['CheckStatus']) || (row.values[10] || '').trim(),
        replenishmentStatus:
          getCellByAliases(row, repIdx, ['ReplenishmentStatus']) ||
          (row.values[11] || '').trim() ||
          'For Replenishment',
        dateReplenished: parseSheetDateToIso(
          getCellByAliases(row, repIdx, ['DateReplenished', 'Date Received']) ||
            (row.values[12] || '').trim()
        ),
        expectedDate: parseSheetDateToIso(
          getCellByAliases(row, repIdx, ['ExpectedDate', 'Expected Date']) ||
            (row.values[13] || '').trim()
        ),
        syncSource: getCellByAliases(row, repIdx, ['SyncSource']) || (row.values[14] || '').trim(),
        remarks: getCellByAliases(row, repIdx, ['Remarks']) || (row.values[15] || '').trim(),
        updatedAt: getCellByAliases(row, repIdx, ['UpdatedAt']) || (row.values[16] || '').trim(),
      });
    }
  }

  // Upgrade online RFPs that are already Replenished (in Online_Replenishment) while still awaiting CV release
  if (onlineReplenishmentRows.length > 0) {
    const replenishedRfpKeys = new Set<string>();
    const replenishedBareRfpNos = new Set<string>();
    for (const rep of onlineReplenishmentRows) {
      const isRep =
        Boolean(rep.dateReplenished && rep.dateReplenished.trim()) ||
        (rep.replenishmentStatus || '').trim().toLowerCase() === 'replenished';
      if (!isRep) continue;
      if (rep.rfpKey) {
        replenishedRfpKeys.add(rep.rfpKey.trim().toUpperCase().replace(/\s+/g, ''));
      }
      if (rep.rfpNo) {
        replenishedBareRfpNos.add(rep.rfpNo.trim().toUpperCase());
      }
    }
    if (replenishedRfpKeys.size > 0 || replenishedBareRfpNos.size > 0) {
      for (const s of soaAll) {
        if (s.lifecycleStatus !== 'RFP Processing' || !s.matchedRfpRef) continue;
        const devRfpKey = `${(s.developer || '').trim().toUpperCase()}-${s.matchedRfpRef.trim().toUpperCase()}`.replace(/\s+/g, '');
        if (
          replenishedRfpKeys.has(devRfpKey) ||
          replenishedBareRfpNos.has(s.matchedRfpRef.trim().toUpperCase())
        ) {
          s.lifecycleStatus = 'Replenished (Awaiting CV)';
        }
      }
    }
  }

  const uniqueAccountLookupsMap = new Map<string, AccountLookupEntry>();
  for (const entry of accountLookupMap.values()) {
    const dedupKey =
      normalizeAccountKey(entry.accountNo) || entry.accountNo.trim().toLowerCase();
    if (!dedupKey) continue;
    const existing = uniqueAccountLookupsMap.get(dedupKey);
    if (!existing || (!existing.accntId && entry.accntId)) {
      uniqueAccountLookupsMap.set(dedupKey, entry);
    }
  }

  // Phase 2A Formula-Free Lean Join Enrichment:
  // Enrich Online_Payment and RFP_Request rows from authoritative SOA + LUT_Accnts so slimmed
  // sheets (dropping copied SOA columns from Online_Payment and 14 formula/copied columns from
  // RFP_Request) remain 100% transparent to every workbench, print template, report, and outbound sync.
  const soaByIdLean = new Map<string, SoaRecord>();
  for (const s of soaAll) {
    if (s.soaId) soaByIdLean.set(s.soaId.trim().toLowerCase(), s);
  }
  const lookupByNormAccLean = new Map<string, AccountLookupEntry>();
  for (const entry of accountLookupMap.values()) {
    const k = normalizeAccountKey(entry.accountNo);
    if (k && !lookupByNormAccLean.has(k)) lookupByNormAccLean.set(k, entry);
  }
  for (const op of onlinePaymentRows) {
    const soa = op.soaId ? soaByIdLean.get(op.soaId.trim().toLowerCase()) : undefined;
    const accLookup = lookupByNormAccLean.get(
      normalizeAccountKey(op.accountNo || soa?.accountNo || '')
    );
    if (!op.type && soa?.type) op.type = soa.type;
    if (!op.type) op.type = 'Bills';
    if (!op.year && soa?.year) op.year = soa.year;
    if (!op.month && soa?.month) op.month = soa.month;
    if (!op.accountNo && soa?.accountNo) op.accountNo = soa.accountNo;
    if (!op.payee) op.payee = soa?.payee || accLookup?.payee || '';
    if (!op.developer) op.developer = soa?.developer || accLookup?.developer || '';
    if (!op.link && soa?.link) op.link = soa.link;
    if (!op.dueDate && soa?.dueDate) op.dueDate = soa.dueDate;
  }
  for (const rfp of rfpAll) {
    const soa = rfp.requestId ? soaByIdLean.get(rfp.requestId.trim().toLowerCase()) : undefined;
    const accLookup = lookupByNormAccLean.get(
      normalizeAccountKey(rfp.accountNo || soa?.accountNo || '')
    );
    if (!rfp.accountNo && soa?.accountNo) rfp.accountNo = soa.accountNo;
    if (!rfp.year && soa?.year) rfp.year = soa.year;
    if (!rfp.month && soa?.month) rfp.month = soa.month;
    if (!rfp.biller) rfp.biller = soa?.payee || accLookup?.payee || '';
    if (!rfp.site) rfp.site = soa?.site || accLookup?.site || '';
    if (!rfp.developer) rfp.developer = soa?.developer || accLookup?.developer || '';
    if (!rfp.submitted && soa?.dateSubmitted) rfp.submitted = soa.dateSubmitted;
    if (!rfp.link && soa?.link) rfp.link = soa.link;
    if (!rfp.dateFrom && soa?.from) rfp.dateFrom = soa.from;
    if (!rfp.dateTo && soa?.to) rfp.dateTo = soa.to;
    if (!rfp.dueDate && soa?.dueDate) rfp.dueDate = soa.dueDate;
    if (!rfp.consumption && soa?.consumption) rfp.consumption = soa.consumption;
    if (!rfp.accountStatus) rfp.accountStatus = accLookup?.status || 'Active';
    if (!rfp.rfpCategory) {
      rfp.rfpCategory = rfp.isOnlineLiquidation ? 'Online Liquidation' : 'Regular';
    }
  }
  for (const grp of rfpGroups) {
    if (!grp.billerSummary || grp.billerSummary === '—') {
      const uniqueBillers = Array.from(
        new Set(grp.rows.map((r) => r.biller.trim()).filter(Boolean))
      );
      grp.billerSummary =
        uniqueBillers.length > 1
          ? `${uniqueBillers[0]} (+${uniqueBillers.length - 1})`
          : uniqueBillers[0] || '—';
    }
    if (!grp.developer) grp.developer = grp.rows.find((r) => r.developer)?.developer || '';
  }

  // Attach cancelled RFP lineage references to every active RFP group (scanning BOTH live RFP_Request
  // AND legacy Migrated_Bills_2026 cancelled RFPs, including alt-CAN account equivalences)
  for (const grp of rfpGroups) {
    if (!grp.isCancelled) {
      const refs = resolveCancelledRfpRefsForGroup(grp, rfpAll, migratedAll, accountEquivalenceMap);
      if (refs.length > 0) {
        grp.replacedCancelledRfpNos = refs;
      }
    }
  }

  // Build grouped legacy 2026 cancelled RFPs from Migrated_Bills_2026 (deduped against live cancelled RFPs)
  const liveCancelledCompositeKeys = new Set<string>();
  for (const g of rfpGroups) {
    if (g.isCancelled && g.rfpNo) {
      liveCancelledCompositeKeys.add(buildRfpCompositeKey(g.developer, g.rfpNo).toLowerCase());
    }
  }
  const migCancelledMap = new Map<string, MigratedBillRecord[]>();
  for (const m of migratedAll) {
    if (!m.isCancelled || !hasRealRfpNo(m.rfpNo)) continue;
    const compKey = buildRfpCompositeKey(m.developer, m.rfpNo);
    if (liveCancelledCompositeKeys.has(compKey.toLowerCase())) continue;
    const list = migCancelledMap.get(compKey) || [];
    list.push(m);
    migCancelledMap.set(compKey, list);
  }
  const migratedCancelledRfpGroups: RfpBatchGroup[] = [];
  for (const [compKey, mRows] of migCancelledMap.entries()) {
    const first = mRows[0];
    const rfpNo = (first.rfpNo || '').trim();
    const developer = mRows.find((r) => r.developer)?.developer || '';
    const rfpDate = mRows.find((r) => r.rfpDate)?.rfpDate || '';
    const payType = mRows.find((r) => r.payType)?.payType || '';
    const isOnlineLiquidation = mRows.some((r) => isMigratedPrfRecord(r));
    const cvNumber = mRows.find((r) => r.cvNo)?.cvNo || '';
    const cvDate = mRows.find((r) => r.cvDate)?.cvDate || '';
    const cvReceivedDate = mRows.find((r) => r.cvReceivedDate)?.cvReceivedDate || '';
    const paymentDate = mRows.find((r) => r.paymentDate)?.paymentDate || '';
    const expectedEbanking = mRows.find((r) => r.expectedEbanking)?.expectedEbanking || '';
    const rawCancel =
      mRows.find((r) => r.rfpCancel)?.rfpCancel ||
      mRows.find((r) => r.migrationNotes && /cancel/i.test(r.migrationNotes))?.migrationNotes ||
      mRows.find((r) => r.status && /cancel/i.test(r.status))?.status ||
      'Cancelled in 2026 Legacy DB';
    const legacyRowTags = mRows
      .map((r) => (r.legacyRow ? `#${r.legacyRow}` : ''))
      .filter(Boolean);
    const cancelReason =
      legacyRowTags.length > 0 && !rawCancel.includes('Legacy Row')
        ? `${rawCancel} (2026 Legacy Row ${legacyRowTags.slice(0, 4).join(', ')}${legacyRowTags.length > 4 ? ` +${legacyRowTags.length - 4}` : ''})`
        : rawCancel;

    const synthRows: RfpRecord[] = mRows.map((m) => {
      const mIsOnline = isMigratedPrfRecord(m);
      return {
        rowIndex: -m.rowIndex,
        requestId:
          m.referenceId && !/^Migrated Row #/i.test(m.referenceId)
            ? m.referenceId
            : `MIG-2026-R${m.rowIndex}`,
        accountNo: m.accountNo,
        year: m.year,
        month: m.month,
        transactionType: m.type || 'Bills',
        accountStatus: 'Active',
        biller: m.biller || '',
        site: m.site || '',
        developer: m.developer || '',
        rfpCategory: mIsOnline ? 'Online Liquidation' : 'Regular',
        submitted: m.dateSubmitted || '',
        link: m.link || '',
        dateFrom: m.dateFrom || '',
        dateTo: m.dateTo || '',
        dueDate: m.dueDate || '',
        consumption: m.consumption || '',
        payType: m.payType || (mIsOnline ? 'PRF' : 'Cheque'),
        rfpNo,
        rfpDate: m.rfpDate || '',
        rfpAmount: m.rfpAmount || m.amount || '',
        rfpCancel: m.rfpCancel || rawCancel,
        rfpStatus: 'Cancelled',
        expectedEbanking: m.expectedEbanking || '',
        cvNumber: m.cvNo || '',
        cvDate: m.cvDate || '',
        cvReceivedDate: m.cvReceivedDate || '',
        paymentDate: m.paymentDate || '',
        isOnlineLiquidation: mIsOnline,
        isCancelled: true,
      };
    });

    const uniqueBillers = Array.from(new Set(synthRows.map((r) => r.biller.trim()).filter(Boolean)));
    const billerSummary =
      uniqueBillers.length === 0
        ? '—'
        : uniqueBillers.length === 1
        ? uniqueBillers[0]
        : `${uniqueBillers[0]} (+${uniqueBillers.length - 1})`;
    const totalAmount = synthRows.reduce((sum, r) => sum + (parseMoneyNumber(r.rfpAmount) ?? 0), 0);

    migratedCancelledRfpGroups.push({
      groupKey: `mig-cancelled::${compKey}`,
      rfpNo,
      rfpDate,
      developer,
      billerSummary,
      payType,
      isOnlineLiquidation,
      isCancelled: true,
      isMultiAccount: synthRows.length > 1,
      accountCount: synthRows.length,
      totalAmount,
      cvNumber,
      cvDate,
      cvReceivedDate,
      paymentDate,
      expectedEbanking,
      cancelReason,
      stage: 'Cancelled',
      rows: synthRows,
      orReceipts: [],
      sourceOrigin: 'Migrated_Bills_2026',
      hasMigratedSource: true,
    });
  }
  migratedCancelledRfpGroups.sort((a, b) => {
    const dateCmp = (b.rfpDate || '').localeCompare(a.rfpDate || '');
    if (dateCmp !== 0) return dateCmp;
    return (b.rfpNo || '').localeCompare(a.rfpNo || '');
  });

  return {
    forProcessAll,
    forProcessQueue,
    forProcessDuplicates,
    soaAll,
    soaWithoutRfp,
    soaHeaders,
    onlinePaymentRows,
    onlinePaymentHeaders,
    onlineReplenishmentRows,
    onlinePaymentTabMissing,
    onlinePaymentHeadersEmpty,
    rfpAll,
    rfpGroups,
    migratedCancelledRfpGroups,
    rfpHeaders,
    cvOrAll,
    cvOrHeaders,
    migratedAll,
    rfpCount,
    migratedCount,
    duplicateIndex,
    accountLookups: Array.from(uniqueAccountLookupsMap.values()).sort((a, b) =>
      a.accountNo.localeCompare(b.accountNo)
    ),
    masterAccounts,
    billers,
    siteLookups,
    accountEquivalenceMap,
    transactionTypes,
    recommendedPayMethodMap,
    payMethodLookups,
    rfpFormatTemplates,
    ebankingLookups,
    specialRules: parseSpecialRulesFromRawTab(tabs[OPERATIONAL_BILLING_TABS.SPECIAL_RULES]),
    loadedAt: new Date().toISOString(),
  };
}

/**
 * Live duplicate checker for the SOA editor form (Account No + Year + Month + Type).
 */
export function findDuplicatesForForm(
  snapshot: BillingWorkspaceSnapshot | null,
  accountNo: string,
  year: string,
  month: string,
  type: string,
  excludeSoaRowIndex?: number
): DuplicateMatch[] {
  if (!snapshot) return [];
  if (isCancelledSoaType(type)) return [];

  const normAcc = normalizeAccountKey(accountNo);
  const linkedNorms =
    (normAcc && snapshot.accountEquivalenceMap?.get(normAcc)) ||
    (normAcc ? new Set([normAcc]) : new Set<string>());

  const combined: DuplicateMatch[] = [];
  const seen = new Set<string>();
  for (const accKey of linkedNorms) {
    const key = buildDuplicateKey(accKey, year, month, type);
    if (!key) continue;
    for (const m of snapshot.duplicateIndex.get(key) || []) {
      const dedupeKey = `${m.source}-${m.rowIndex}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      combined.push(m);
    }
  }
  if (excludeSoaRowIndex === undefined) return combined;

  return combined.filter((m) => !(m.source === 'SOA' && m.rowIndex === excludeSoaRowIndex));
}

/* ======================= WRITE OPERATIONS (SOA & ONLINE_PAYMENT) ======================= */

export function formatOptionalNumericForSheet(raw: string): number | string {
  const cleaned = parseMoneyString(raw);
  if (!cleaned) return '';
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : '';
}

export function mapCanonicalFieldsToLiveHeaders(
  liveHeaders: string[],
  fieldSpecs: Array<{ aliases: string[]; value: string | number }>
): Record<string, string | number> {
  const record: Record<string, string | number> = {};
  const headerIndex = buildHeaderIndex(liveHeaders);

  for (const spec of fieldSpecs) {
    let matchedHeader: string | null = null;
    for (const alias of spec.aliases) {
      const idx = headerIndex.get(normalizeHeader(alias));
      if (idx !== undefined && liveHeaders[idx]) {
        matchedHeader = liveHeaders[idx];
        break;
      }
    }
    if (matchedHeader) {
      record[matchedHeader] = spec.value;
    } else if (spec.aliases[0]) {
      record[spec.aliases[0]] = spec.value;
    }
  }
  return record;
}

/**
 * Builds a header-mapped record for `SOA` (including `Payee` and handling any column ordering).
 */
function buildSoaRecordPayload(
  form: SoaFormValues,
  liveHeaders?: string[]
): Record<string, string | number> {
  const yearNum = Number(normalizeYearValue(form.year));
  const specs: Array<{ aliases: string[]; value: string | number }> = [
    { aliases: ['SOA ID', 'SOA_ID'], value: form.soaId.trim() },
    { aliases: ['Type', 'Transaction Type'], value: form.type.trim() },
    {
      aliases: ['Year', 'Billing Year'],
      value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : form.year.trim(),
    },
    { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(form.month) },
    { aliases: ['Account No', 'Account_No', 'AccountNo', 'Account Number'], value: form.accountNo.trim() },
    { aliases: ['Payee', 'Biller', 'Utility', 'Provider'], value: form.payee.trim() },
    { aliases: ['Site', 'Site Code', 'SiteCode'], value: form.site.trim() },
    {
      aliases: ['Date Submitted', 'Submitted At', 'Submitted Date', 'Submitted'],
      value: formatIsoDateForSheet(form.dateSubmitted),
    },
    { aliases: ['Link', 'Drive Folder Link', 'Drive Link'], value: form.link.trim() },
    { aliases: ['Developer', 'Company'], value: form.developer.trim() },
    { aliases: ['From', 'Cycle From'], value: formatIsoDateForSheet(form.from) },
    { aliases: ['To', 'Cycle To'], value: formatIsoDateForSheet(form.to) },
    { aliases: ['Due Date'], value: formatIsoDateForSheet(form.dueDate) },
    { aliases: ['Grace Period'], value: formatIsoDateForSheet(form.gracePeriod) },
    { aliases: ['Consumption'], value: form.consumption.trim() },
    { aliases: ['Arrear', 'Arrears'], value: formatOptionalNumericForSheet(form.arrear) },
    { aliases: ['Current Due', 'Current Amount'], value: formatOptionalNumericForSheet(form.currentDue) },
    { aliases: ['Amount Before Due'], value: formatOptionalNumericForSheet(form.amountBeforeDue) },
    { aliases: ['Total Due', 'Total Amount'], value: formatOptionalNumericForSheet(form.totalDue) },
  ];

  const liveHasDateCreated = Boolean(
    liveHeaders &&
      liveHeaders.some((h) => {
        const n = normalizeHeader(h);
        return n === 'datecreated' || n === 'createdat' || n === 'createddate' || n === 'dateencoded';
      })
  );
  if (liveHasDateCreated) {
    specs.push({
      aliases: ['Date Created', 'Created At', 'Created Date', 'Date Encoded'],
      value: formatIsoDateForSheet(todayIsoDate()),
    });
  }

  const liveHasOneOff = Boolean(
    liveHeaders &&
      liveHeaders.some((h) => {
        const n = normalizeHeader(h);
        return n === 'isoneoff' || n === 'oneoff';
      })
  );
  if (form.isOneOff || liveHasOneOff) {
    specs.push({
      aliases: [SOA_ONE_OFF_HEADER, 'One-Off', 'One Off'],
      value: form.isOneOff ? 'Yes' : '',
    });
  }

  return mapCanonicalFieldsToLiveHeaders(
    liveHeaders && liveHeaders.length > 0 ? liveHeaders : Array.from(SOA_SHEET_HEADERS),
    specs
  );
}

export async function appendSoaRecord(
  dbConfig: DatabaseConfig,
  form: SoaFormValues,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  liveHeaders?: string[],
  options?: { allowDuplicateOverride?: boolean }
): Promise<{ rowIndex: number }> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Encoding an SOA requires Apps Script Bridge mode.');
  }
  const effectiveHeaders =
    liveHeaders && liveHeaders.length > 0 ? liveHeaders : Array.from(SOA_SHEET_HEADERS);
  const record = buildSoaRecordPayload(form, effectiveHeaders);

  const res = await appsScriptPost<{ rowIndex: number }>(dbConfig.appsScriptUrl, {
    action: 'opsAppendRow',
    spreadsheetId,
    sheetName: OPERATIONAL_BILLING_TABS.SOA,
    headerRowIndex: 1,
    record,
    headers: effectiveHeaders,
    concurrencyGuard: {
      type: 'soa_unique',
      soaId: form.soaId.trim(),
      accountNo: form.accountNo.trim(),
      year: form.year.trim(),
      month: form.month.trim(),
      transactionType: form.type.trim() || 'Bills',
      allowDuplicateOverride: Boolean(options?.allowDuplicateOverride),
    },
    auditMeta: buildAuditMeta({
      recordKey: form.soaId.trim() || form.accountNo.trim(),
      summary: `Encoded SOA ${form.soaId.trim() || form.accountNo.trim()} (${form.month} ${form.year} · ${form.payee || form.accountNo})`,
    }),
  });
  return { rowIndex: res.rowIndex };
}

export async function updateSoaRecord(
  dbConfig: DatabaseConfig,
  rowIndex: number,
  form: SoaFormValues,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  liveHeaders?: string[],
  snapshotOverride?: BillingWorkspaceSnapshot | null
): Promise<void> {
  const effectiveHeaders =
    liveHeaders && liveHeaders.length > 0 ? liveHeaders : Array.from(SOA_SHEET_HEADERS);
  const record = buildSoaRecordPayload(form, effectiveHeaders);

  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Updating an SOA requires Apps Script Bridge mode.');
  }

  const cleanSoaId = form.soaId.trim();
  const soaAuditMeta = buildAuditMeta({
    recordKey: cleanSoaId || form.accountNo.trim(),
    summary: `Updated SOA ${cleanSoaId || `Row #${rowIndex}`} (${form.accountNo})`,
  });

  // Phase 1 Cascade-Sync (v1.21.0): automatically propagate authoritative SOA metadata fixes
  // to any linked active Online_Payment and RFP_Request rows in the same atomic opsMultiWrite,
  // while strictly preserving intentional Online_Payment overrides & RFP/CV disbursement fields.
  const activeSnap = snapshotOverride || cachedSnapshotValue;
  const linkedOpUpdates: Array<Record<string, unknown>> = [];
  const linkedRfpUpdates: Array<Record<string, unknown>> = [];

  if (cleanSoaId && activeSnap) {
    const soaIdLow = cleanSoaId.toLowerCase();
    const prevSoa = (activeSnap.soaAll || []).find(
      (s) => s.rowIndex === rowIndex || s.soaId.trim().toLowerCase() === soaIdLow
    );
    const opHeaders =
      activeSnap.onlinePaymentHeaders && activeSnap.onlinePaymentHeaders.length > 0
        ? activeSnap.onlinePaymentHeaders
        : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
    const rfpHeaders =
      activeSnap.rfpHeaders && activeSnap.rfpHeaders.length > 0
        ? activeSnap.rfpHeaders
        : Array.from(DEFAULT_RFP_HEADERS);

    for (const op of activeSnap.onlinePaymentRows || []) {
      if (isMovedToChequeStatus(op.status)) continue;
      if ((op.soaId || '').trim().toLowerCase() !== soaIdLow) continue;
      const opFields: Array<{ aliases: string[]; value: string | number }> = [
        { aliases: ['Type', 'Transaction Type'], value: form.type.trim() || 'Bills' },
        { aliases: ['Year', 'Billing Year'], value: form.year.trim() },
        { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(form.month) },
        { aliases: ['Account No', 'Account_No', 'AccountNo'], value: form.accountNo.trim() },
        { aliases: ['Payee', 'Biller'], value: form.payee.trim() },
        { aliases: ['Developer', 'Company'], value: form.developer.trim() },
        { aliases: ['Link', 'Drive Folder Link'], value: form.link.trim() },
      ];
      // Preserve intentional Online_Payment overrides: only cascade Due Date / Total Due / Amount Before Due if unchanged from prior SOA
      const prevDueIso = parseSheetDateToIso(prevSoa?.dueDate || '');
      const opDueIso = parseSheetDateToIso(op.dueDate || '');
      if (!prevSoa || !opDueIso || opDueIso === prevDueIso) {
        opFields.push({ aliases: ['Due Date'], value: formatIsoDateForSheet(form.dueDate) });
      }
      const prevTot = parseMoneyNumber(prevSoa?.totalDue || '');
      const opTot = parseMoneyNumber(op.totalDue || '');
      if (!prevSoa || opTot === null || prevTot === null || Math.abs(opTot - prevTot) < 0.01) {
        opFields.push({
          aliases: ['Total Due', 'Total Amount'],
          value: formatOptionalNumericForSheet(form.totalDue),
        });
      }
      const prevBefore = parseMoneyNumber(prevSoa?.amountBeforeDue || '');
      const opBefore = parseMoneyNumber(op.amountBeforeDue || '');
      if (!prevSoa || opBefore === null || prevBefore === null || Math.abs(opBefore - prevBefore) < 0.01) {
        opFields.push({
          aliases: ['Amount Before Due'],
          value: formatOptionalNumericForSheet(form.amountBeforeDue),
        });
      }
      linkedOpUpdates.push({
        rowIndex: op.rowIndex,
        record: mapCanonicalFieldsToLiveHeaders(opHeaders, opFields),
        recordKey: cleanSoaId,
        expectedKeyColumn: 'SOA ID',
        expectedKeyValue: cleanSoaId,
        summary: `Cascade-synced Online_Payment from edited SOA ${cleanSoaId}`,
      });
    }

    for (const rfp of activeSnap.rfpAll || []) {
      if (rfp.isCancelled) continue;
      if ((rfp.requestId || '').trim().toLowerCase() !== soaIdLow) continue;
      const yearNum = Number(normalizeYearValue(form.year));
      const rfpFields: Array<{ aliases: string[]; value: string | number }> = [
        { aliases: ['Account_No', 'Account No', 'AccountNo'], value: form.accountNo.trim() },
        {
          aliases: ['Year', 'Billing Year'],
          value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : form.year.trim(),
        },
        { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(form.month) },
        { aliases: ['Transaction Type'], value: form.type.trim() || 'Bills' },
        { aliases: ['Biller', 'Payee'], value: form.payee.trim() },
        { aliases: ['Site', 'Site Code'], value: form.site.trim() },
        { aliases: ['Developer', 'Company'], value: form.developer.trim() },
        { aliases: ['Link', 'Drive Folder Link'], value: form.link.trim() },
        { aliases: ['Date From', 'From'], value: formatIsoDateForSheet(form.from) },
        { aliases: ['Date To', 'To'], value: formatIsoDateForSheet(form.to) },
        { aliases: ['Due Date'], value: formatIsoDateForSheet(form.dueDate) },
        { aliases: ['Consumption'], value: form.consumption.trim() },
      ];
      linkedRfpUpdates.push({
        rowIndex: rfp.rowIndex,
        record: mapCanonicalFieldsToLiveHeaders(rfpHeaders, rfpFields),
        recordKey: `${rfp.rfpNo || cleanSoaId} / ${form.accountNo.trim()}`,
        expectedKeyColumn: rfp.requestId ? 'Request ID' : '',
        expectedKeyValue: rfp.requestId || '',
        summary: `Cascade-synced RFP_Request (${rfp.rfpNo}) from edited SOA ${cleanSoaId}`,
      });
    }
  }

  if (linkedOpUpdates.length > 0 || linkedRfpUpdates.length > 0) {
    const operations: Array<Record<string, unknown>> = [
      {
        op: 'batchUpdate',
        sheetName: OPERATIONAL_BILLING_TABS.SOA,
        headerRowIndex: 1,
        headers: effectiveHeaders,
        updates: [
          {
            rowIndex,
            record,
            recordKey: cleanSoaId || form.accountNo.trim(),
            expectedKeyColumn: cleanSoaId ? 'SOA ID' : '',
            expectedKeyValue: cleanSoaId || '',
            summary: `Updated SOA ${cleanSoaId || `Row #${rowIndex}`} (${form.accountNo})`,
          },
        ],
        auditMeta: soaAuditMeta,
      },
    ];
    if (linkedOpUpdates.length > 0) {
      operations.push({
        op: 'batchUpdate',
        sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
        headerRowIndex: 1,
        updates: linkedOpUpdates,
        auditMeta: soaAuditMeta,
      });
    }
    if (linkedRfpUpdates.length > 0) {
      operations.push({
        op: 'batchUpdate',
        sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
        headerRowIndex: 1,
        updates: linkedRfpUpdates,
        auditMeta: soaAuditMeta,
      });
    }

    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsMultiWrite',
      spreadsheetId,
      auditMeta: soaAuditMeta,
      operations,
    });
    return;
  }

  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsUpdateRow',
    spreadsheetId,
    headerRowIndex: 1,
    sheetName: OPERATIONAL_BILLING_TABS.SOA,
    rowIndex,
    record,
    ...(cleanSoaId ? { expectedKeyColumn: 'SOA ID', expectedKeyValue: cleanSoaId } : {}),
    auditMeta: soaAuditMeta,
  });
}

export async function cancelSoaRecord(
  dbConfig: DatabaseConfig,
  rowIndex: number,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  _liveHeaders?: string[]
): Promise<void> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Cancelling an SOA requires Apps Script Bridge mode.');
  }
  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsUpdateRow',
    spreadsheetId,
    sheetName: OPERATIONAL_BILLING_TABS.SOA,
    rowIndex,
    record: { Type: SOA_CANCELLED_TYPE },
    auditMeta: buildAuditMeta({
      actionType: 'CANCEL',
      summary: `Cancelled SOA Row #${rowIndex}`,
    }),
  });
}

export interface AutoAdvanceProcessedItem {
  soaId: string;
  accountNo: string;
  rfpNo: string;
  cvNumber: string;
  dueDateIso: string;
  rfpRowIndex: number;
  cvOrRowIndex: number;
  rfpRecord: RfpRecord;
  cvOrRecord: CvOrRecord;
}

/**
 * Generates a guaranteed-unique `-ADV` RFP Number (`YYYY-MM-NNNNNNN-ADV`) and matching
 * `-ADV` CV Number (`CV-YYYY-MM-NNNNNNN-ADV`) anchored to the bill's Due Date (`YYYY-MM`).
 * Does NOT collide with or advance Accounting's standard `YYYY-MM-NNNNNNN` RFP sequence.
 */
export function generateNextAdvanceRfpAndCvNumbers(
  snapshot: BillingWorkspaceSnapshot | null,
  effectiveDueDateIso: string,
  reservedRfpNos?: Set<string>,
  reservedCvNos?: Set<string>
): { rfpNo: string; cvNumber: string } {
  const iso = parseSheetDateToIso(effectiveDueDateIso) || todayIsoDate();
  const dateParts = /^(\d{4})-(\d{2})/.exec(iso);
  const now = new Date();
  const yr = dateParts ? dateParts[1] : String(now.getFullYear());
  const mo = dateParts ? dateParts[2] : String(now.getMonth() + 1).padStart(2, '0');

  const existingRfps = new Set<string>();
  const existingCvs = new Set<string>();
  for (const r of snapshot?.rfpAll || []) {
    if (r.rfpNo) existingRfps.add(r.rfpNo.trim().toUpperCase());
    if (r.cvNumber) existingCvs.add(r.cvNumber.trim().toUpperCase());
  }
  for (const o of snapshot?.cvOrAll || []) {
    if (o.rfpNo) existingRfps.add(o.rfpNo.trim().toUpperCase());
    if (o.cvNo) existingCvs.add(o.cvNo.trim().toUpperCase());
  }
  for (const m of snapshot?.migratedAll || []) {
    if (m.rfpNo) existingRfps.add(m.rfpNo.trim().toUpperCase());
    if (m.cvNo) existingCvs.add(m.cvNo.trim().toUpperCase());
  }
  if (reservedRfpNos) {
    reservedRfpNos.forEach((v) => existingRfps.add(v.trim().toUpperCase()));
  }
  if (reservedCvNos) {
    reservedCvNos.forEach((v) => existingCvs.add(v.trim().toUpperCase()));
  }

  const rfpRx = new RegExp(`^${yr}-${mo}-(\\d+)-ADV$`, 'i');
  const cvRx = new RegExp(`^CV-${yr}-${mo}-(\\d+)-ADV$`, 'i');

  let maxRfpSeq = 0;
  existingRfps.forEach((val) => {
    const match = rfpRx.exec(val);
    if (match) maxRfpSeq = Math.max(maxRfpSeq, Number(match[1]) || 0);
  });

  let maxCvSeq = 0;
  existingCvs.forEach((val) => {
    const match = cvRx.exec(val);
    if (match) maxCvSeq = Math.max(maxCvSeq, Number(match[1]) || 0);
  });

  let seq = Math.max(maxRfpSeq, maxCvSeq) + 1;
  let rfpNo = `${yr}-${mo}-${String(seq).padStart(7, '0')}-ADV`;
  let cvNumber = `CV-${yr}-${mo}-${String(seq).padStart(7, '0')}-ADV`;

  while (existingRfps.has(rfpNo.toUpperCase()) || existingCvs.has(cvNumber.toUpperCase())) {
    seq += 1;
    rfpNo = `${yr}-${mo}-${String(seq).padStart(7, '0')}-ADV`;
    cvNumber = `CV-${yr}-${mo}-${String(seq).padStart(7, '0')}-ADV`;
  }

  reservedRfpNos?.add(rfpNo.toUpperCase());
  reservedCvNos?.add(cvNumber.toUpperCase());

  return { rfpNo, cvNumber };
}

interface AutoAdvanceSourceInput {
  soaId: string;
  type: string;
  year: string;
  month: string;
  accountNo: string;
  payee: string;
  site: string;
  dateSubmitted: string;
  link: string;
  developer: string;
  from: string;
  to: string;
  dueDate: string;
  consumption: string;
  totalDue: string;
}

function buildAutoAdvanceRowArtifacts(
  soaInput: AutoAdvanceSourceInput,
  snapshot: BillingWorkspaceSnapshot | null,
  rfpHeaders: string[],
  cvOrHeaders: string[],
  reservedRfpNos?: Set<string>,
  reservedCvNos?: Set<string>
): {
  rfpNo: string;
  cvNumber: string;
  dueDateIso: string;
  rfpSheetRecord: Record<string, string | number>;
  cvOrSheetRecord: Record<string, string | number>;
  rfpMemoryBase: Omit<RfpRecord, 'rowIndex'>;
  cvOrMemoryBase: Omit<CvOrRecord, 'rowIndex'>;
} {
  const effectiveDueDateIso =
    parseSheetDateToIso(soaInput.dueDate) ||
    soaInput.dueDate.trim() ||
    parseSheetDateToIso(soaInput.to) ||
    todayIsoDate();
  const dueDateSheet = formatIsoDateForSheet(effectiveDueDateIso) || todaySheetDate();
  const { rfpNo, cvNumber } = generateNextAdvanceRfpAndCvNumbers(
    snapshot,
    effectiveDueDateIso,
    reservedRfpNos,
    reservedCvNos
  );

  const normAcc = normalizeAccountKey(soaInput.accountNo);
  const lookup = (snapshot?.accountLookups || []).find(
    (l) => normalizeAccountKey(l.accountNo) === normAcc
  );
  const resolvedDeveloper = (soaInput.developer || lookup?.developer || '').trim();
  const resolvedSite = (soaInput.site || lookup?.site || '').trim();
  const resolvedBiller = (soaInput.payee || lookup?.payee || '').trim();
  const resolvedAccountStatus = (lookup?.status || 'Active').trim();
  const normalizedYear = normalizeYearValue(soaInput.year);
  const normalizedMonth = normalizeMonthName(soaInput.month);
  const yearNum = Number(normalizedYear);
  const parsedAmountStr = parseMoneyString(soaInput.totalDue) || '0.00';
  const sheetAmountVal = formatOptionalNumericForSheet(parsedAmountStr);

  const rfpSheetRecord = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
    { aliases: ['Request ID', 'SOA ID', 'SOA_ID'], value: soaInput.soaId.trim() },
    { aliases: ['Account_No', 'Account No', 'AccountNo'], value: soaInput.accountNo.trim() },
    {
      aliases: ['Year', 'Billing Year'],
      value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : normalizedYear,
    },
    { aliases: ['Month', 'Billing Month'], value: normalizedMonth },
    { aliases: ['Transaction Type'], value: soaInput.type.trim() || 'Bills' },
    { aliases: ['Account Status'], value: resolvedAccountStatus },
    { aliases: ['Biller', 'Payee'], value: resolvedBiller },
    { aliases: ['Site', 'Site Code'], value: resolvedSite },
    { aliases: ['Developer', 'Company'], value: resolvedDeveloper },
    { aliases: ['Type'], value: 'Regular' },
    {
      aliases: ['Submitted', 'Date Submitted'],
      value: formatIsoDateForSheet(soaInput.dateSubmitted),
    },
    { aliases: ['Link', 'Drive Folder Link'], value: soaInput.link.trim() },
    { aliases: ['Date From', 'From'], value: formatIsoDateForSheet(soaInput.from) },
    { aliases: ['Date To', 'To'], value: formatIsoDateForSheet(soaInput.to) },
    { aliases: ['Due Date'], value: dueDateSheet },
    { aliases: ['Consumption'], value: soaInput.consumption.trim() },
    { aliases: ['Pay Type', 'Payment Type'], value: 'ADVANCE' },
    { aliases: ['RFP No', 'RFP ID'], value: rfpNo },
    { aliases: ['RFP Date'], value: dueDateSheet },
    { aliases: ['RFP Amount', 'Amount'], value: sheetAmountVal },
    { aliases: ['RFP Cancel'], value: '' },
    { aliases: ['RFP Status', 'Status'], value: 'Paid' },
    { aliases: ['CV Number', 'CV No', 'CV_No'], value: cvNumber },
    { aliases: ['CV Date'], value: dueDateSheet },
    {
      aliases: ['Date Received', 'CV Date Received', 'CV Received Date', 'Received Date'],
      value: dueDateSheet,
    },
    { aliases: ['Payment Date'], value: dueDateSheet },
  ]);

  const cvOrSheetRecord = mapCanonicalFieldsToLiveHeaders(cvOrHeaders, [
    { aliases: ['Developer', 'Company'], value: resolvedDeveloper },
    { aliases: ['RFP No', 'RFP_No', 'RFP ID'], value: rfpNo },
    { aliases: ['CV No', 'CV Number', 'CV_No'], value: cvNumber },
    { aliases: ['CV Date'], value: dueDateSheet },
    { aliases: ['Receipt Type', 'OR Type', 'Receipt'], value: 'ADVANCE' },
    { aliases: ['Receipt Date', 'OR Date', 'Payment Date'], value: dueDateSheet },
    { aliases: ['Account No', 'Account_No', 'AccountNo'], value: soaInput.accountNo.trim() },
    { aliases: ['Receipt No', 'OR Number', 'Reference No'], value: cvNumber },
    { aliases: ['Amount', 'Receipt Amount'], value: sheetAmountVal },
  ]);

  const rfpMemoryBase: Omit<RfpRecord, 'rowIndex'> = {
    requestId: soaInput.soaId.trim(),
    accountNo: soaInput.accountNo.trim(),
    year: normalizedYear,
    month: normalizedMonth,
    transactionType: soaInput.type.trim() || 'Bills',
    accountStatus: resolvedAccountStatus,
    biller: resolvedBiller,
    site: resolvedSite,
    developer: resolvedDeveloper,
    rfpCategory: 'Regular',
    submitted: parseSheetDateToIso(soaInput.dateSubmitted) || soaInput.dateSubmitted.trim(),
    link: soaInput.link.trim(),
    dateFrom: parseSheetDateToIso(soaInput.from) || soaInput.from.trim(),
    dateTo: parseSheetDateToIso(soaInput.to) || soaInput.to.trim(),
    dueDate: effectiveDueDateIso,
    consumption: soaInput.consumption.trim(),
    payType: 'ADVANCE',
    rfpNo,
    rfpDate: effectiveDueDateIso,
    rfpAmount: parsedAmountStr,
    rfpCancel: '',
    rfpStatus: 'Paid',
    cvNumber,
    cvDate: effectiveDueDateIso,
    cvReceivedDate: effectiveDueDateIso,
    paymentDate: effectiveDueDateIso,
    expectedEbanking: '',
    isCancelled: false,
    isOnlineLiquidation: false,
  };

  const cvOrMemoryBase: Omit<CvOrRecord, 'rowIndex'> = {
    developer: resolvedDeveloper,
    rfpNo,
    cvNo: cvNumber,
    cvDate: effectiveDueDateIso,
    receiptType: 'ADVANCE',
    receiptDate: effectiveDueDateIso,
    accountNo: soaInput.accountNo.trim(),
    receiptNo: cvNumber,
    amount: parsedAmountStr,
  };

  return {
    rfpNo,
    cvNumber,
    dueDateIso: effectiveDueDateIso,
    rfpSheetRecord,
    cvOrSheetRecord,
    rfpMemoryBase,
    cvOrMemoryBase,
  };
}

/**
 * Appends an SOA row and, when the bill is fully covered by an advance (`full_advance` or
 * `overpayment_credit`), atomically runs it all the way through `RFP_Request` (`-ADV` RFP & CV,
 * `Pay Type = ADVANCE`, `RFP Status = Paid`) and `CV_OR` (`Receipt Type = ADVANCE`), using the
 * bill's Due Date for all generated dates.
 */
export async function appendSoaWithAutoAdvance(
  dbConfig: DatabaseConfig,
  form: SoaFormValues,
  snapshot: BillingWorkspaceSnapshot | null,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  options?: { allowDuplicateOverride?: boolean }
): Promise<{ rowIndex: number; autoAdvanced: AutoAdvanceProcessedItem | null }> {
  const isCancelled = isCancelledSoaType(form.type);
  const treatmentInfo = classifySoaBillingTreatment({
    type: form.type.trim(),
    arrear: form.arrear,
    currentDue: form.currentDue,
    totalDue: form.totalDue,
    isCancelled,
  });

  if (isCancelled || !isAutoAdvanceBillingTreatment(treatmentInfo.treatment)) {
    const res = await appendSoaRecord(
      dbConfig,
      form,
      spreadsheetId,
      snapshot?.soaHeaders,
      options
    );
    return { rowIndex: res.rowIndex, autoAdvanced: null };
  }

  const soaHeaders =
    snapshot?.soaHeaders && snapshot.soaHeaders.length > 0
      ? snapshot.soaHeaders
      : Array.from(SOA_SHEET_HEADERS);
  const rfpHeaders = ensureDateReceivedHeader(
    snapshot?.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS)
  );
  const cvOrHeaders =
    snapshot?.cvOrHeaders && snapshot.cvOrHeaders.length > 0
      ? snapshot.cvOrHeaders
      : Array.from(DEFAULT_CV_OR_HEADERS);

  const soaRecord = buildSoaRecordPayload(form, soaHeaders);
  const artifacts = buildAutoAdvanceRowArtifacts(form, snapshot, rfpHeaders, cvOrHeaders);

  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Auto-processing advance SOAs requires Apps Script Bridge mode.');
  }

  const soaAuditMeta = buildAuditMeta({
    actorUsername,
    recordKey: form.soaId.trim() || form.accountNo.trim(),
    summary: `Encoded Advance SOA ${form.soaId.trim() || form.accountNo.trim()} (${form.month} ${form.year} · ${form.payee || form.accountNo})`,
  });
  const rfpAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'Auto-Advance Settlement',
    recordKey: artifacts.rfpNo,
    summary: `Auto-generated Advance RFP ${artifacts.rfpNo} & CV ${artifacts.cvNumber} (Due Date ${artifacts.dueDateIso}) for ${form.soaId.trim() || form.accountNo.trim()}`,
  });
  const cvOrAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'Auto-Advance Settlement',
    recordKey: `${artifacts.rfpNo} / ${artifacts.cvNumber}`,
    summary: `Auto-generated ADVANCE OR in CV_OR for ${artifacts.rfpNo} (CV ${artifacts.cvNumber})`,
  });

  const urlKey = dbConfig.appsScriptUrl.trim();
  let soaRowIndex = 2;
  let rfpRowIndex = 2;
  let cvOrRowIndex = 2;
  let executedAtomically = false;

  if (!legacyMultiWriteUrls.has(urlKey)) {
    try {
      const multiRes = await appsScriptPost<{
        results?: Array<{ startRowIndex?: number; createdCount?: number }>;
      }>(dbConfig.appsScriptUrl, {
        action: 'opsMultiWrite',
        spreadsheetId,
        auditMeta: rfpAuditMeta,
        concurrencyGuard: {
          type: 'soa_unique',
          soaId: form.soaId.trim(),
          accountNo: form.accountNo.trim(),
          year: form.year.trim(),
          month: form.month.trim(),
          transactionType: form.type.trim() || 'Bills',
          allowDuplicateOverride: Boolean(options?.allowDuplicateOverride),
        },
        operations: [
          {
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.SOA,
            headerRowIndex: 1,
            records: [soaRecord],
            headers: soaHeaders,
            auditMeta: soaAuditMeta,
          },
          {
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
            headerRowIndex: 1,
            records: [artifacts.rfpSheetRecord],
            headers: rfpHeaders,
            auditMeta: rfpAuditMeta,
          },
          {
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
            headerRowIndex: 1,
            records: [artifacts.cvOrSheetRecord],
            headers: cvOrHeaders,
            createIfMissing: true,
            auditMeta: cvOrAuditMeta,
          },
        ],
      });
      soaRowIndex = multiRes.results?.[0]?.startRowIndex ?? 2;
      rfpRowIndex = multiRes.results?.[1]?.startRowIndex ?? 2;
      cvOrRowIndex = multiRes.results?.[2]?.startRowIndex ?? 2;
      executedAtomically = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('Unsupported operational action: opsMultiWrite')) {
        legacyMultiWriteUrls.add(urlKey);
      } else {
        throw err;
      }
    }
  }

  if (!executedAtomically) {
    const soaRes = await appendSoaRecord(dbConfig, form, spreadsheetId, soaHeaders);
    soaRowIndex = soaRes.rowIndex;

    const rfpRes = await appsScriptPost<{ startRowIndex?: number }>(dbConfig.appsScriptUrl, {
      action: 'opsBatchAppendRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      headerRowIndex: 1,
      records: [artifacts.rfpSheetRecord],
      headers: rfpHeaders,
      auditMeta: rfpAuditMeta,
    });
    rfpRowIndex = rfpRes.startRowIndex ?? 2;

    const cvOrRes = await appsScriptPost<{ startRowIndex?: number }>(dbConfig.appsScriptUrl, {
      action: 'opsBatchAppendRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
      headerRowIndex: 1,
      records: [artifacts.cvOrSheetRecord],
      headers: cvOrHeaders,
      createIfMissing: true,
      auditMeta: cvOrAuditMeta,
    });
    cvOrRowIndex = cvOrRes.startRowIndex ?? 2;
  }

  return {
    rowIndex: soaRowIndex,
    autoAdvanced: {
      soaId: form.soaId.trim(),
      accountNo: form.accountNo.trim(),
      rfpNo: artifacts.rfpNo,
      cvNumber: artifacts.cvNumber,
      dueDateIso: artifacts.dueDateIso,
      rfpRowIndex,
      cvOrRowIndex,
      rfpRecord: { ...artifacts.rfpMemoryBase, rowIndex: rfpRowIndex },
      cvOrRecord: { ...artifacts.cvOrMemoryBase, rowIndex: cvOrRowIndex },
    },
  };
}

/**
 * Appends 1 or more SOA forms (e.g., primary bill + prior-month arrears + separate past-due penalty)
 * in a SINGLE atomic POST (`opsBatchAppendRows` or `opsMultiWrite` if any row qualifies for Auto-Advance).
 */
export async function appendSoaBatchWithAutoAdvance(
  dbConfig: DatabaseConfig,
  forms: SoaFormValues[],
  snapshot: BillingWorkspaceSnapshot | null,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  options?: { allowDuplicateOverride?: boolean }
): Promise<{ rowIndices: number[]; autoAdvancedItems: AutoAdvanceProcessedItem[] }> {
  if (forms.length === 0) {
    return { rowIndices: [], autoAdvancedItems: [] };
  }
  if (forms.length === 1) {
    const single = await appendSoaWithAutoAdvance(
      dbConfig,
      forms[0],
      snapshot,
      actorUsername,
      spreadsheetId,
      options
    );
    return {
      rowIndices: [single.rowIndex],
      autoAdvancedItems: single.autoAdvanced ? [single.autoAdvanced] : [],
    };
  }
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Encoding SOAs requires Apps Script Bridge mode.');
  }

  const soaHeaders =
    snapshot?.soaHeaders && snapshot.soaHeaders.length > 0
      ? snapshot.soaHeaders
      : Array.from(SOA_SHEET_HEADERS);
  const rfpHeaders = ensureDateReceivedHeader(
    snapshot?.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS)
  );
  const cvOrHeaders =
    snapshot?.cvOrHeaders && snapshot.cvOrHeaders.length > 0
      ? snapshot.cvOrHeaders
      : Array.from(DEFAULT_CV_OR_HEADERS);

  const soaRecords = forms.map((f) => buildSoaRecordPayload(f, soaHeaders));
  const reservedRfps = new Set<string>();
  const reservedCvs = new Set<string>();
  const advPrepared: Array<{
    form: SoaFormValues;
    artifacts: ReturnType<typeof buildAutoAdvanceRowArtifacts>;
  }> = [];

  for (const f of forms) {
    const isCancelled = isCancelledSoaType(f.type);
    const treatmentInfo = classifySoaBillingTreatment({
      type: f.type.trim(),
      arrear: f.arrear,
      currentDue: f.currentDue,
      totalDue: f.totalDue,
      isCancelled,
    });
    if (!isCancelled && isAutoAdvanceBillingTreatment(treatmentInfo.treatment)) {
      const artifacts = buildAutoAdvanceRowArtifacts(
        f,
        snapshot,
        rfpHeaders,
        cvOrHeaders,
        reservedRfps,
        reservedCvs
      );
      advPrepared.push({ form: f, artifacts });
    }
  }

  const primary = forms[0];
  const soaGuard = {
    type: 'soa_unique',
    soaId: primary.soaId.trim(),
    accountNo: primary.accountNo.trim(),
    year: primary.year.trim(),
    month: primary.month.trim(),
    transactionType: primary.type.trim() || 'Bills',
    allowDuplicateOverride: Boolean(options?.allowDuplicateOverride),
    items: forms.map((f, idx) => ({
      soaId: f.soaId.trim(),
      accountNo: f.accountNo.trim(),
      year: f.year.trim(),
      month: f.month.trim(),
      transactionType: f.type.trim() || 'Bills',
      allowDuplicateOverride: idx === 0 ? Boolean(options?.allowDuplicateOverride) : false,
    })),
  };

  const soaAuditMeta = buildAuditMeta({
    actorUsername,
    recordKey: primary.soaId.trim() || primary.accountNo.trim(),
    summary: `Encoded ${forms.length} SOA record(s) starting with ${primary.soaId.trim() || primary.accountNo.trim()} (${primary.month} ${primary.year} · ${primary.payee || primary.accountNo})`,
  });

  if (advPrepared.length === 0) {
    const res = await appsScriptPost<{ startRowIndex?: number; createdCount?: number }>(
      dbConfig.appsScriptUrl,
      {
        action: 'opsBatchAppendRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.SOA,
        headerRowIndex: 1,
        records: soaRecords,
        headers: soaHeaders,
        concurrencyGuard: soaGuard,
        auditMeta: soaAuditMeta,
      }
    );
    const startRow = res.startRowIndex ?? 2;
    return {
      rowIndices: forms.map((_, idx) => startRow + idx),
      autoAdvancedItems: [],
    };
  }

  const rfpAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'Auto-Advance Settlement',
    recordKey: advPrepared.map((a) => a.artifacts.rfpNo).join(', '),
    summary: `Auto-generated ${advPrepared.length} Advance RFP/CV entry(ies) during batched SOA intake`,
  });
  const cvOrAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'Auto-Advance Settlement',
    recordKey: advPrepared.map((a) => `${a.artifacts.rfpNo} / ${a.artifacts.cvNumber}`).join(', '),
    summary: `Auto-generated ${advPrepared.length} ADVANCE OR entry(ies) in CV_OR during batched SOA intake`,
  });

  const multiRes = await appsScriptPost<{
    results?: Array<{ startRowIndex?: number; createdCount?: number }>;
  }>(dbConfig.appsScriptUrl, {
    action: 'opsMultiWrite',
    spreadsheetId,
    auditMeta: soaAuditMeta,
    concurrencyGuard: soaGuard,
    operations: [
      {
        op: 'batchAppend',
        sheetName: OPERATIONAL_BILLING_TABS.SOA,
        headerRowIndex: 1,
        records: soaRecords,
        headers: soaHeaders,
        auditMeta: soaAuditMeta,
      },
      {
        op: 'batchAppend',
        sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
        headerRowIndex: 1,
        records: advPrepared.map((a) => a.artifacts.rfpSheetRecord),
        headers: rfpHeaders,
        auditMeta: rfpAuditMeta,
      },
      {
        op: 'batchAppend',
        sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
        headerRowIndex: 1,
        records: advPrepared.map((a) => a.artifacts.cvOrSheetRecord),
        headers: cvOrHeaders,
        createIfMissing: true,
        auditMeta: cvOrAuditMeta,
      },
    ],
  });

  const soaStart = multiRes.results?.[0]?.startRowIndex ?? 2;
  const rfpStart = multiRes.results?.[1]?.startRowIndex ?? 2;
  const cvOrStart = multiRes.results?.[2]?.startRowIndex ?? 2;

  return {
    rowIndices: forms.map((_, idx) => soaStart + idx),
    autoAdvancedItems: advPrepared.map(({ form: f, artifacts }, idx) => ({
      soaId: f.soaId.trim(),
      accountNo: f.accountNo.trim(),
      rfpNo: artifacts.rfpNo,
      cvNumber: artifacts.cvNumber,
      dueDateIso: artifacts.dueDateIso,
      rfpRowIndex: rfpStart + idx,
      cvOrRowIndex: cvOrStart + idx,
      rfpRecord: { ...artifacts.rfpMemoryBase, rowIndex: rfpStart + idx },
      cvOrRecord: { ...artifacts.cvOrMemoryBase, rowIndex: cvOrStart + idx },
    })),
  };
}

/**
 * Retroactively or post-edit auto-processes one or more existing un-RFP'd advance SOAs
 * (`full_advance` / `overpayment_credit`) into `RFP_Request` (`-ADV` RFP & CV, `Paid`)
 * and `CV_OR` (`Receipt Type = ADVANCE`) in a single atomic multi-tab write.
 */
export async function autoProcessAdvanceSoas(
  dbConfig: DatabaseConfig,
  soaRecords: SoaRecord[],
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<{ processedCount: number; items: AutoAdvanceProcessedItem[] }> {
  const eligible = soaRecords.filter(
    (s) => !s.isCancelled && !s.hasRfp && isAutoAdvanceBillingTreatment(s.billingTreatment)
  );
  if (eligible.length === 0) {
    return { processedCount: 0, items: [] };
  }
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Auto-processing advance SOAs requires Apps Script Bridge mode.');
  }

  const rfpHeaders = ensureDateReceivedHeader(
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS)
  );
  const cvOrHeaders =
    snapshot.cvOrHeaders && snapshot.cvOrHeaders.length > 0
      ? snapshot.cvOrHeaders
      : Array.from(DEFAULT_CV_OR_HEADERS);

  const reservedRfpNos = new Set<string>();
  const reservedCvNos = new Set<string>();
  const built = eligible.map((soa) => ({
    soa,
    artifacts: buildAutoAdvanceRowArtifacts(
      soa,
      snapshot,
      rfpHeaders,
      cvOrHeaders,
      reservedRfpNos,
      reservedCvNos
    ),
  }));

  const rfpSheetRecords = built.map((b) => b.artifacts.rfpSheetRecord);
  const cvOrSheetRecords = built.map((b) => b.artifacts.cvOrSheetRecord);

  const rfpAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'Auto-Advance Settlement',
    recordKey: built.length === 1 ? built[0].artifacts.rfpNo : `${built.length} Advance SOAs`,
    summary:
      built.length === 1
        ? `Auto-generated Advance RFP ${built[0].artifacts.rfpNo} & CV ${built[0].artifacts.cvNumber} (Due Date ${built[0].artifacts.dueDateIso})`
        : `Batch auto-processed ${built.length} advance-settled SOA(s) with unique -ADV RFP & CV numbers`,
  });
  const cvOrAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'Auto-Advance Settlement',
    recordKey:
      built.length === 1
        ? `${built[0].artifacts.rfpNo} / ${built[0].artifacts.cvNumber}`
        : `${built.length} Advance ORs`,
    summary: `Auto-generated ${built.length} ADVANCE receipt row(s) in CV_OR`,
  });

  const urlKey = dbConfig.appsScriptUrl.trim();
  let rfpStartRow = 2;
  let cvOrStartRow = 2;
  let executedAtomically = false;

  if (!legacyMultiWriteUrls.has(urlKey)) {
    try {
      const multiRes = await appsScriptPost<{
        results?: Array<{ startRowIndex?: number; createdCount?: number }>;
      }>(dbConfig.appsScriptUrl, {
        action: 'opsMultiWrite',
        spreadsheetId,
        auditMeta: rfpAuditMeta,
        operations: [
          {
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
            records: rfpSheetRecords,
            headers: rfpHeaders,
            auditMeta: rfpAuditMeta,
          },
          {
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
            records: cvOrSheetRecords,
            headers: cvOrHeaders,
            createIfMissing: true,
            auditMeta: cvOrAuditMeta,
          },
        ],
      });
      rfpStartRow = multiRes.results?.[0]?.startRowIndex ?? 2;
      cvOrStartRow = multiRes.results?.[1]?.startRowIndex ?? 2;
      executedAtomically = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('Unsupported operational action: opsMultiWrite')) {
        legacyMultiWriteUrls.add(urlKey);
      } else {
        throw err;
      }
    }
  }

  if (!executedAtomically) {
    const rfpRes = await appsScriptPost<{ startRowIndex?: number }>(dbConfig.appsScriptUrl, {
      action: 'opsBatchAppendRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      records: rfpSheetRecords,
      headers: rfpHeaders,
      auditMeta: rfpAuditMeta,
    });
    rfpStartRow = rfpRes.startRowIndex ?? 2;

    const cvOrRes = await appsScriptPost<{ startRowIndex?: number }>(dbConfig.appsScriptUrl, {
      action: 'opsBatchAppendRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
      records: cvOrSheetRecords,
      headers: cvOrHeaders,
      createIfMissing: true,
      auditMeta: cvOrAuditMeta,
    });
    cvOrStartRow = cvOrRes.startRowIndex ?? 2;
  }

  const items: AutoAdvanceProcessedItem[] = built.map((b, idx) => ({
    soaId: b.soa.soaId,
    accountNo: b.soa.accountNo,
    rfpNo: b.artifacts.rfpNo,
    cvNumber: b.artifacts.cvNumber,
    dueDateIso: b.artifacts.dueDateIso,
    rfpRowIndex: rfpStartRow + idx,
    cvOrRowIndex: cvOrStartRow + idx,
    rfpRecord: { ...b.artifacts.rfpMemoryBase, rowIndex: rfpStartRow + idx },
    cvOrRecord: { ...b.artifacts.cvOrMemoryBase, rowIndex: cvOrStartRow + idx },
  }));

  return { processedCount: items.length, items };
}

/**
 * Optimistically patches the cached BillingWorkspaceSnapshot with auto-generated
 * `-ADV` RFP_Request rows, CV_OR rows, RfpBatchGroups (stage = Paid), and linked SOA status.
 */
export function patchSnapshotAfterAutoAdvance(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  items: AutoAdvanceProcessedItem[],
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot {
  if (!items || items.length === 0) return snapshot;

  const itemBySoaId = new Map<string, AutoAdvanceProcessedItem>();
  const itemByCombo = new Map<string, AutoAdvanceProcessedItem>();
  for (const item of items) {
    if (item.soaId) itemBySoaId.set(item.soaId.trim().toLowerCase(), item);
    const ck = buildDuplicateKey(
      item.rfpRecord.accountNo,
      item.rfpRecord.year,
      item.rfpRecord.month,
      item.rfpRecord.transactionType
    );
    if (ck) itemByCombo.set(ck, item);
  }

  const rfpAll = [...snapshot.rfpAll, ...items.map((it) => it.rfpRecord)];
  const cvOrAll = [...snapshot.cvOrAll, ...items.map((it) => it.cvOrRecord)];

  const newGroups: RfpBatchGroup[] = items.map((it) => ({
    groupKey: buildRfpCompositeKey(it.rfpRecord.developer, it.rfpNo),
    rfpNo: it.rfpNo,
    rfpDate: it.dueDateIso,
    developer: it.rfpRecord.developer,
    billerSummary: it.rfpRecord.biller || '—',
    payType: it.rfpRecord.payType,
    isOnlineLiquidation: false,
    isCancelled: false,
    isMultiAccount: false,
    accountCount: 1,
    totalAmount: parseMoneyNumber(it.rfpRecord.rfpAmount) ?? 0,
    cvNumber: it.cvNumber,
    cvDate: it.dueDateIso,
    cvReceivedDate: it.dueDateIso,
    paymentDate: it.dueDateIso,
    expectedEbanking: '',
    cancelReason: '',
    stage: 'Paid',
    rows: [it.rfpRecord],
    orReceipts: [it.cvOrRecord],
  }));

  const rfpGroups = [...snapshot.rfpGroups, ...newGroups].sort((a, b) => {
    const dateCmp = (b.rfpDate || '').localeCompare(a.rfpDate || '');
    if (dateCmp !== 0) return dateCmp;
    return (b.rows[0]?.rowIndex || 0) - (a.rows[0]?.rowIndex || 0);
  });

  const soaAll = snapshot.soaAll.map((rec) => {
    if (rec.isCancelled || rec.hasRfp) return rec;
    const ck = buildDuplicateKey(rec.accountNo, rec.year, rec.month, rec.type);
    const matched =
      (rec.soaId ? itemBySoaId.get(rec.soaId.trim().toLowerCase()) : undefined) ||
      (ck ? itemByCombo.get(ck) : undefined);
    if (!matched) return rec;
    return {
      ...rec,
      hasRfp: true,
      matchedRfpRef: matched.rfpNo,
      matchedCvNo: matched.cvNumber,
      lifecycleStatus: 'Paid' as SoaLifecycleStatus,
    };
  });
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const duplicateIndex = new Map<string, DuplicateMatch[]>();
  snapshot.duplicateIndex.forEach((list, k) => duplicateIndex.set(k, [...list]));
  for (const it of items) {
    const key = buildDuplicateKey(
      it.rfpRecord.accountNo,
      it.rfpRecord.year,
      it.rfpRecord.month,
      it.rfpRecord.transactionType
    );
    if (key) {
      addDuplicateToIndex(duplicateIndex, key, {
        source: 'RFP_Request',
        referenceId: it.rfpNo,
        rowIndex: it.rfpRowIndex,
        accountNo: extractBaseAccountNo(it.rfpRecord.accountNo),
        year: it.rfpRecord.year,
        month: it.rfpRecord.month,
        type: it.rfpRecord.transactionType,
      });
    }
  }

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    soaAll,
    soaWithoutRfp,
    rfpAll,
    rfpGroups,
    cvOrAll,
    duplicateIndex,
    rfpCount: snapshot.rfpCount + items.length,
    loadedAt: new Date().toISOString(),
  };

  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

const ONLINE_PAYMENT_DUE_DATE_ALIASES = ['Due Date', 'AI Due Date'];
const ONLINE_PAYMENT_BEFORE_DUE_ALIASES = ['Amount Before Due', 'Before Due'];
const ONLINE_PAYMENT_TOTAL_DUE_ALIASES = [
  'Total Due',
  'Total Amount',
  'Amount',
  'Amount Due',
  'Payable',
];
const ONLINE_PAYMENT_PAY_TYPE_ALIASES = [
  'Pay Type',
  'Payment Type',
  'Payment Method',
  'Pay Method',
  'Mode of Payment',
  'Reco Pay Method',
  'Suggested Pay Type',
];
const ONLINE_PAYMENT_STATUS_ALIASES = ['Status', 'Payment Status'];
const ONLINE_PAYMENT_PAYMENT_DATE_ALIASES = ['Payment Date', 'Date Paid', 'Paid Date'];
const ONLINE_PAYMENT_ACTUAL_PAID_ALIASES = ['Actual Amount Paid', 'Amount Paid', 'Actual Paid'];
const ONLINE_PAYMENT_TX_FEE_ALIASES = ['Transaction Fee', 'Tx Fee'];
const ONLINE_PAYMENT_TR_FEE_ALIASES = ['Transfer Fee', 'Bank Transfer Fee'];
const ONLINE_PAYMENT_REF_ALIASES = ['Payment Ref / OR', 'Payment Ref', 'OR Number', 'Ref No'];
const ONLINE_PAYMENT_PAID_BY_ALIASES = ['Paid By', 'Payer'];
const ONLINE_PAYMENT_SOURCE_FUND_ALIASES = ['Source Fund', 'Channel / Source Fund', 'Payment Channel'];
const ONLINE_PAYMENT_COVERED_PERIODS_ALIASES = ['CoveredPeriods', 'Covered Periods'];

export function mergeOnlinePaymentHeadersWithNative(liveHeaders: string[]): string[] {
  const base =
    liveHeaders && liveHeaders.length > 0
      ? [...liveHeaders]
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const existingNorm = new Set(base.map((h) => normalizeHeader(h)));
  for (const h of DEFAULT_ONLINE_PAYMENT_HEADERS) {
    if (!existingNorm.has(normalizeHeader(h))) {
      base.push(h);
      existingNorm.add(normalizeHeader(h));
    }
  }
  return base;
}

function findMatchedHeaderName(
  liveHeaders: string[],
  headerIndex: Map<string, number>,
  aliases: string[]
): string | null {
  for (const alias of aliases) {
    const idx = headerIndex.get(normalizeHeader(alias));
    if (idx !== undefined && liveHeaders[idx]) {
      return liveHeaders[idx];
    }
  }
  return null;
}

/**
 * Builds a header-mapped payload for `Online_Payment` dynamically matched to live sheet headers.
 * Accepts optional per-field overrides so Online_Payment can differ from the original SOA record.
 */
function buildOnlinePaymentRecordPayload(
  soa: SoaRecord,
  liveHeaders: string[],
  actorUsername: string,
  override?: OnlinePaymentOverride
): Record<string, string | number> {
  const today = new Date();
  const todayFormatted = `${today.getMonth() + 1}/${today.getDate()}/${today.getFullYear()}`;
  const effectiveYearStr = override?.targetYear?.trim() || soa.year;
  const effectiveMonthStr = normalizeMonthName(override?.targetMonth?.trim() || soa.month);
  const yearNum = Number(normalizeYearValue(effectiveYearStr));
  const effectiveDueDate = override?.dueDate !== undefined ? override.dueDate : soa.dueDate;
  const effectiveAmountBeforeDue =
    override?.amountBeforeDue !== undefined ? override.amountBeforeDue : soa.amountBeforeDue;
  const effectiveTotalDue = override?.totalDue !== undefined ? override.totalDue : soa.totalDue;
  const effectivePayType =
    override?.payType !== undefined && override.payType.trim()
      ? override.payType.trim()
      : isOnlinePayMethod(soa.recommendedPayType)
      ? soa.recommendedPayType.trim()
      : 'Online';
  const effectiveStatus =
    override?.status !== undefined && override.status.trim()
      ? override.status.trim()
      : 'Pending';

  const specs: Array<{ aliases: string[]; value: string | number }> = [
    { aliases: ['SOA ID', 'SOA_ID', 'SOA Ref', 'SOA', 'Reference ID', 'Request ID'], value: soa.soaId },
    { aliases: ['Type', 'Transaction Type', 'SOA Type', 'Bill Type'], value: soa.type },
    {
      aliases: ['Year', 'Billing Year'],
      value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : effectiveYearStr,
    },
    { aliases: ['Month', 'Billing Month'], value: effectiveMonthStr },
    { aliases: ['Period', 'Billing Period'], value: `${effectiveMonthStr} ${effectiveYearStr}`.trim() },
    { aliases: ['Account No', 'Account_No', 'AccountNo', 'Account Number'], value: soa.accountNo },
    { aliases: ['Payee', 'Biller', 'Utility', 'Provider', 'Vendor', 'Merchant'], value: soa.payee },
    { aliases: ['Developer', 'Company', 'Entity'], value: soa.developer },
    { aliases: ['From', 'Cycle From'], value: formatIsoDateForSheet(soa.from) },
    { aliases: ['To', 'Cycle To'], value: formatIsoDateForSheet(soa.to) },
    { aliases: ONLINE_PAYMENT_DUE_DATE_ALIASES, value: formatIsoDateForSheet(effectiveDueDate) },
    { aliases: ['Grace Period'], value: formatIsoDateForSheet(soa.gracePeriod) },
    { aliases: ['Consumption'], value: soa.consumption },
    { aliases: ['Arrear', 'Arrears'], value: formatOptionalNumericForSheet(soa.arrear) },
    { aliases: ['Current Due', 'Current Amount'], value: formatOptionalNumericForSheet(soa.currentDue) },
    {
      aliases: ONLINE_PAYMENT_BEFORE_DUE_ALIASES,
      value: formatOptionalNumericForSheet(effectiveAmountBeforeDue),
    },
    {
      aliases: ONLINE_PAYMENT_TOTAL_DUE_ALIASES,
      value: formatOptionalNumericForSheet(effectiveTotalDue),
    },
    {
      aliases: ONLINE_PAYMENT_PAY_TYPE_ALIASES,
      value: effectivePayType,
    },
    { aliases: ['Link', 'Drive Folder Link', 'Drive Link', 'Bill Link', 'Scan Link'], value: soa.link },
    { aliases: ONLINE_PAYMENT_STATUS_ALIASES, value: effectiveStatus },
    { aliases: ['Date Added', 'Added Date', 'Created At', 'Timestamp', 'Date'], value: todayFormatted },
    { aliases: ['Added By', 'Encoded By', 'Prepared By', 'User'], value: actorUsername },
    ...(override?.coveredPeriods && override.coveredPeriods.length > 0
      ? [{ aliases: ['CoveredPeriods', 'Covered Periods'], value: override.coveredPeriods.join(', ') }]
      : []),
  ];

  return mapCanonicalFieldsToLiveHeaders(liveHeaders, specs);
}

export async function appendOnlinePaymentRecords(
  dbConfig: DatabaseConfig,
  records: SoaRecord[],
  liveHeaders: string[],
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  options?: {
    needsHeaderRow?: boolean;
    overridesByRowIndex?: Record<number, OnlinePaymentOverride>;
  }
): Promise<{ createdCount: number; startRowIndex: number }> {
  if (records.length === 0) {
    return { createdCount: 0, startRowIndex: 2 };
  }

  const effectiveHeaders =
    liveHeaders && liveHeaders.length > 0
      ? liveHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const payloads = records.map((soa) =>
    buildOnlinePaymentRecordPayload(
      soa,
      effectiveHeaders,
      actorUsername,
      options?.overridesByRowIndex?.[soa.rowIndex]
    )
  );

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    const res = await appsScriptPost<{ createdCount: number; startRowIndex?: number }>(
      dbConfig.appsScriptUrl,
      {
        action: 'opsBatchAppendRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
        headerRowIndex: 1,
        records: payloads,
        headers: effectiveHeaders,
        createIfMissing: true,
        concurrencyGuard: {
          type: 'online_payment_unique',
          soaIds: records.map((r) => r.soaId).filter(Boolean),
        },
        auditMeta: buildAuditMeta({
          actorUsername,
          moduleSource: 'Online Payment',
          summary: `Queued ${payloads.length} SOA record(s) to Online_Payment`,
        }),
      }
    );
    return {
      createdCount: res.createdCount ?? payloads.length,
      startRowIndex: res.startRowIndex ?? 2,
    };
  }

  throw new Error('Queueing to Online_Payment requires Apps Script Bridge mode.');
}

export function buildOnlinePaymentPatchRecord(
  updates: OnlinePaymentOverride,
  effectiveHeaders: string[]
): Record<string, string | number> {
  const headerIndex = buildHeaderIndex(effectiveHeaders);
  const patchRecord: Record<string, string | number> = {};

  const assignField = (aliases: string[], value: string | number) => {
    const matched = findMatchedHeaderName(effectiveHeaders, headerIndex, aliases);
    if (matched) {
      patchRecord[matched] = value;
    }
  };

  if (updates.dueDate !== undefined) {
    assignField(ONLINE_PAYMENT_DUE_DATE_ALIASES, formatIsoDateForSheet(updates.dueDate));
  }
  if (updates.amountBeforeDue !== undefined) {
    assignField(
      ONLINE_PAYMENT_BEFORE_DUE_ALIASES,
      formatOptionalNumericForSheet(updates.amountBeforeDue)
    );
  }
  if (updates.totalDue !== undefined) {
    assignField(ONLINE_PAYMENT_TOTAL_DUE_ALIASES, formatOptionalNumericForSheet(updates.totalDue));
  }
  if (updates.payType !== undefined) {
    assignField(ONLINE_PAYMENT_PAY_TYPE_ALIASES, updates.payType.trim());
  }
  if (updates.status !== undefined) {
    assignField(ONLINE_PAYMENT_STATUS_ALIASES, updates.status.trim());
  }
  if (updates.paymentDate !== undefined) {
    assignField(ONLINE_PAYMENT_PAYMENT_DATE_ALIASES, formatIsoDateForSheet(updates.paymentDate));
  }
  if (updates.actualAmountPaid !== undefined) {
    assignField(
      ONLINE_PAYMENT_ACTUAL_PAID_ALIASES,
      formatOptionalNumericForSheet(updates.actualAmountPaid)
    );
  }
  if (updates.transactionFee !== undefined) {
    assignField(
      ONLINE_PAYMENT_TX_FEE_ALIASES,
      formatOptionalNumericForSheet(updates.transactionFee)
    );
  }
  if (updates.transferFee !== undefined) {
    assignField(
      ONLINE_PAYMENT_TR_FEE_ALIASES,
      formatOptionalNumericForSheet(updates.transferFee)
    );
  }
  if (updates.sourceFund !== undefined) {
    assignField(ONLINE_PAYMENT_SOURCE_FUND_ALIASES, updates.sourceFund.trim());
  }
  if (updates.paymentRef !== undefined) {
    assignField(ONLINE_PAYMENT_REF_ALIASES, updates.paymentRef.trim());
  }
  if (updates.paidBy !== undefined) {
    assignField(ONLINE_PAYMENT_PAID_BY_ALIASES, updates.paidBy.trim());
  }
  if (updates.coveredPeriods !== undefined) {
    assignField(
      ONLINE_PAYMENT_COVERED_PERIODS_ALIASES,
      updates.coveredPeriods.filter((p) => p.trim()).join(', ')
    );
  }

  return patchRecord;
}

/**
 * Updates only the Online_Payment row (e.g. Due Date, Total Due) without touching the original SOA sheet.
 */
export async function updateOnlinePaymentRecord(
  dbConfig: DatabaseConfig,
  existingRow: OnlinePaymentRecord,
  updates: OnlinePaymentOverride,
  liveHeaders: string[],
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<void> {
  const effectiveHeaders =
    liveHeaders && liveHeaders.length > 0
      ? liveHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const patchRecord = buildOnlinePaymentPatchRecord(updates, effectiveHeaders);
  if (Object.keys(patchRecord).length === 0) {
    throw new Error('No matching editable headers were found in Online_Payment.');
  }

  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Updating Online_Payment requires Apps Script Bridge mode.');
  }

  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsUpdateRow',
    spreadsheetId,
    sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
    headerRowIndex: 1,
    rowIndex: existingRow.rowIndex,
    record: patchRecord,
    ...(existingRow.soaId
      ? { expectedKeyColumn: 'SOA ID', expectedKeyValue: existingRow.soaId }
      : {}),
    auditMeta: buildAuditMeta({
      moduleSource: 'Online Payment',
      recordKey: existingRow.soaId || existingRow.accountNo,
      summary: `Updated Online_Payment ${existingRow.soaId || existingRow.accountNo}${updates.status ? ` → ${updates.status}` : ''}`,
    }),
  });
}

/* ======================= INSTANT POST-WRITE SNAPSHOT PATCHERS ======================= */

export function patchSnapshotAfterAppendSoa(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  form: SoaFormValues,
  rowIndex: number,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot {
  const isCancelled = isCancelledSoaType(form.type);
  const normalizedMonth = normalizeMonthName(form.month);
  const normalizedYear = normalizeYearValue(form.year);
  const parsedArrear = parseMoneyString(form.arrear);
  const parsedCurrentDue = parseMoneyString(form.currentDue);
  const parsedAmountBeforeDue = parseMoneyString(form.amountBeforeDue);
  const parsedTotalDue = parseMoneyString(form.totalDue);
  const treatmentInfo = classifySoaBillingTreatment({
    type: form.type.trim(),
    arrear: parsedArrear,
    currentDue: parsedCurrentDue,
    totalDue: parsedTotalDue,
    isCancelled,
  });
  const newRecord: SoaRecord = {
    rowIndex,
    soaId: form.soaId.trim(),
    type: form.type.trim(),
    year: normalizedYear,
    month: normalizedMonth,
    accountNo: form.accountNo.trim(),
    payee: form.payee.trim(),
    site: form.site.trim(),
    dateSubmitted: parseSheetDateToIso(form.dateSubmitted) || form.dateSubmitted.trim(),
    dateCreated:
      parseSheetDateToIso(form.dateSubmitted) || form.dateSubmitted.trim() || todayIsoDate(),
    link: form.link.trim(),
    developer: form.developer.trim(),
    from: form.from.trim(),
    to: form.to.trim(),
    dueDate: form.dueDate.trim(),
    gracePeriod: form.gracePeriod.trim(),
    consumption: form.consumption.trim(),
    arrear: parsedArrear,
    currentDue: parsedCurrentDue,
    amountBeforeDue: parsedAmountBeforeDue,
    totalDue: parsedTotalDue,
    recommendedPayType: lookupRecommendedPayMethod(
      form.payee.trim(),
      snapshot.recommendedPayMethodMap
    ),
    isCancelled,
    hasRfp: false,
    matchedRfpRef: null,
    matchedCvNo: null,
    isInOnlinePayment: false,
    onlinePaymentStatus: '',
    lifecycleStatus: resolveUnlinkedSoaLifecycleStatus(isCancelled, treatmentInfo),
    billingTreatment: treatmentInfo.treatment,
    requiresDisbursement: treatmentInfo.requiresDisbursement,
    advanceDepositAmount: treatmentInfo.advanceDepositAmount,
    advanceApplied: treatmentInfo.advanceApplied,
    creditRemaining: treatmentInfo.creditRemaining,
  };

  const soaAll = [...snapshot.soaAll, newRecord];
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const duplicateIndex = new Map<string, DuplicateMatch[]>();
  snapshot.duplicateIndex.forEach((list, k) => duplicateIndex.set(k, [...list]));
  if (!isCancelled) {
    const key = buildDuplicateKey(
      newRecord.accountNo,
      newRecord.year,
      newRecord.month,
      newRecord.type
    );
    if (key) {
      addDuplicateToIndex(duplicateIndex, key, {
        source: 'SOA',
        referenceId: newRecord.soaId || `SOA Row #${rowIndex}`,
        rowIndex,
        accountNo: extractBaseAccountNo(newRecord.accountNo),
        year: newRecord.year,
        month: newRecord.month,
        type: newRecord.type,
      });
    }
  }

  const encodedIdLower = newRecord.soaId.toLowerCase();
  const forProcessAll = snapshot.forProcessAll.map((item) =>
    !isCancelled && encodedIdLower && item.requestId.trim().toLowerCase() === encodedIdLower
      ? { ...item, alreadyEncodedSoaId: newRecord.soaId }
      : item
  );
  const forProcessQueue = snapshot.forProcessQueue.filter(
    (item) => !(encodedIdLower && item.requestId.trim().toLowerCase() === encodedIdLower)
  );
  const forProcessDuplicates = snapshot.forProcessDuplicates.filter(
    (item) => !(encodedIdLower && item.requestId.trim().toLowerCase() === encodedIdLower)
  );

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    forProcessAll,
    forProcessQueue,
    forProcessDuplicates,
    soaAll,
    soaWithoutRfp,
    duplicateIndex,
    loadedAt: new Date().toISOString(),
  };

  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

export function patchSnapshotAfterUpdateSoa(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  rowIndex: number,
  form: SoaFormValues,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot {
  const isCancelled = isCancelledSoaType(form.type);
  const soaAll = snapshot.soaAll.map((rec) => {
    if (rec.rowIndex !== rowIndex) return rec;
    const payee = form.payee.trim();
    const parsedArrear = parseMoneyString(form.arrear);
    const parsedCurrentDue = parseMoneyString(form.currentDue);
    const parsedAmountBeforeDue = parseMoneyString(form.amountBeforeDue);
    const parsedTotalDue = parseMoneyString(form.totalDue);
    const treatmentInfo = classifySoaBillingTreatment({
      type: form.type.trim(),
      arrear: parsedArrear,
      currentDue: parsedCurrentDue,
      totalDue: parsedTotalDue,
      isCancelled,
    });
    const nextLifecycle: SoaLifecycleStatus = isCancelled
      ? 'Cancelled'
      : rec.hasRfp || rec.isInOnlinePayment
      ? rec.lifecycleStatus
      : resolveUnlinkedSoaLifecycleStatus(false, treatmentInfo);
    return {
      ...rec,
      soaId: form.soaId.trim(),
      type: form.type.trim(),
      year: normalizeYearValue(form.year),
      month: normalizeMonthName(form.month),
      accountNo: form.accountNo.trim(),
      payee,
      site: form.site.trim(),
      dateSubmitted: parseSheetDateToIso(form.dateSubmitted) || form.dateSubmitted.trim(),
      dateCreated:
        rec.dateCreated ||
        parseSheetDateToIso(form.dateSubmitted) ||
        form.dateSubmitted.trim(),
      link: form.link.trim(),
      developer: form.developer.trim(),
      from: form.from.trim(),
      to: form.to.trim(),
      dueDate: form.dueDate.trim(),
      gracePeriod: form.gracePeriod.trim(),
      consumption: form.consumption.trim(),
      arrear: parsedArrear,
      currentDue: parsedCurrentDue,
      amountBeforeDue: parsedAmountBeforeDue,
      totalDue: parsedTotalDue,
      recommendedPayType: lookupRecommendedPayMethod(payee, snapshot.recommendedPayMethodMap),
      isCancelled,
      lifecycleStatus: nextLifecycle,
      billingTreatment: treatmentInfo.treatment,
      requiresDisbursement: treatmentInfo.requiresDisbursement,
      advanceDepositAmount: treatmentInfo.advanceDepositAmount,
      advanceApplied: treatmentInfo.advanceApplied,
      creditRemaining: treatmentInfo.creditRemaining,
    };
  });
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const duplicateIndex = new Map<string, DuplicateMatch[]>();
  snapshot.duplicateIndex.forEach((list, k) => {
    const filtered = list.filter((m) => !(m.source === 'SOA' && m.rowIndex === rowIndex));
    if (filtered.length > 0) duplicateIndex.set(k, filtered);
  });
  if (!isCancelled) {
    const updatedRec = soaAll.find((r) => r.rowIndex === rowIndex);
    if (updatedRec) {
      const key = buildDuplicateKey(
        updatedRec.accountNo,
        updatedRec.year,
        updatedRec.month,
        updatedRec.type
      );
      if (key) {
        addDuplicateToIndex(duplicateIndex, key, {
          source: 'SOA',
          referenceId: updatedRec.soaId || `SOA Row #${rowIndex}`,
          rowIndex,
          accountNo: extractBaseAccountNo(updatedRec.accountNo),
          year: updatedRec.year,
          month: updatedRec.month,
          type: updatedRec.type,
        });
      }
    }
  }

  const cleanSoaId = form.soaId.trim();
  const soaIdLow = cleanSoaId.toLowerCase();
  const prevSoa = snapshot.soaAll.find(
    (s) => s.rowIndex === rowIndex || (soaIdLow && s.soaId.trim().toLowerCase() === soaIdLow)
  );
  const nextYear = normalizeYearValue(form.year);
  const nextMonth = normalizeMonthName(form.month);
  const nextType = form.type.trim() || 'Bills';
  const nextAccountNo = form.accountNo.trim();
  const nextPayee = form.payee.trim();
  const nextSite = form.site.trim();
  const nextDeveloper = form.developer.trim();
  const nextLink = form.link.trim();
  const nextFrom = form.from.trim();
  const nextTo = form.to.trim();
  const nextDueDate = form.dueDate.trim();
  const nextConsumption = form.consumption.trim();
  const nextTotalDue = parseMoneyString(form.totalDue);
  const nextAmountBeforeDue = parseMoneyString(form.amountBeforeDue);

  // Mirror Phase 1 Cascade-Sync (updateSoaRecord) in memory so immediate autoSyncPrfOutboundFeedSilent
  // and all UI views see the updated Month/Year/Account/Period on linked Online_Payment & RFP_Request rows.
  const prevDueIso = parseSheetDateToIso(prevSoa?.dueDate || '');
  const prevTot = parseMoneyNumber(prevSoa?.totalDue || '');
  const prevBefore = parseMoneyNumber(prevSoa?.amountBeforeDue || '');

  const onlinePaymentRows =
    soaIdLow && snapshot.onlinePaymentRows
      ? snapshot.onlinePaymentRows.map((op) => {
          if (isMovedToChequeStatus(op.status)) return op;
          if ((op.soaId || '').trim().toLowerCase() !== soaIdLow) return op;
          const opDueIso = parseSheetDateToIso(op.dueDate || '');
          const shouldCascadeDue = !prevSoa || !opDueIso || opDueIso === prevDueIso;
          const opTot = parseMoneyNumber(op.totalDue || '');
          const shouldCascadeTot =
            !prevSoa || opTot === null || prevTot === null || Math.abs(opTot - prevTot) < 0.01;
          const opBefore = parseMoneyNumber(op.amountBeforeDue || '');
          const shouldCascadeBefore =
            !prevSoa ||
            opBefore === null ||
            prevBefore === null ||
            Math.abs(opBefore - prevBefore) < 0.01;
          return {
            ...op,
            type: nextType,
            year: nextYear,
            month: nextMonth,
            accountNo: nextAccountNo,
            payee: nextPayee,
            developer: nextDeveloper,
            link: nextLink,
            ...(shouldCascadeDue ? { dueDate: nextDueDate } : {}),
            ...(shouldCascadeTot ? { totalDue: nextTotalDue } : {}),
            ...(shouldCascadeBefore ? { amountBeforeDue: nextAmountBeforeDue } : {}),
          };
        })
      : snapshot.onlinePaymentRows;

  const patchRfpRow = (rfp: RfpRecord): RfpRecord => {
    if (rfp.isCancelled || !soaIdLow) return rfp;
    if ((rfp.requestId || '').trim().toLowerCase() !== soaIdLow) return rfp;
    return {
      ...rfp,
      accountNo: nextAccountNo,
      year: nextYear,
      month: nextMonth,
      transactionType: nextType,
      biller: nextPayee,
      site: nextSite,
      developer: nextDeveloper,
      link: nextLink,
      dateFrom: nextFrom,
      dateTo: nextTo,
      dueDate: nextDueDate,
      consumption: nextConsumption,
    };
  };

  const rfpAll = soaIdLow ? snapshot.rfpAll.map(patchRfpRow) : snapshot.rfpAll;
  const rfpGroups = soaIdLow
    ? snapshot.rfpGroups.map((g) => {
        const hasMatch = g.rows.some(
          (r) => !r.isCancelled && (r.requestId || '').trim().toLowerCase() === soaIdLow
        );
        return hasMatch ? { ...g, rows: g.rows.map(patchRfpRow) } : g;
      })
    : snapshot.rfpGroups;

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    soaAll,
    soaWithoutRfp,
    onlinePaymentRows,
    rfpAll,
    rfpGroups,
    duplicateIndex,
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

export function patchSnapshotAfterCancelSoa(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  rowIndex: number,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot {
  const soaAll = snapshot.soaAll.map((rec) =>
    rec.rowIndex === rowIndex
      ? { ...rec, type: SOA_CANCELLED_TYPE, isCancelled: true, lifecycleStatus: 'Cancelled' as SoaLifecycleStatus }
      : rec
  );
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const duplicateIndex = new Map<string, DuplicateMatch[]>();
  snapshot.duplicateIndex.forEach((list, k) => {
    const filtered = list.filter((m) => !(m.source === 'SOA' && m.rowIndex === rowIndex));
    if (filtered.length > 0) duplicateIndex.set(k, filtered);
  });

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    soaAll,
    soaWithoutRfp,
    duplicateIndex,
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

export function patchSnapshotAfterAppendOnlinePayments(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  records: SoaRecord[],
  actorUsername: string,
  startRowIndex: number,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  overridesByRowIndex?: Record<number, OnlinePaymentOverride>
): BillingWorkspaceSnapshot {
  const effectiveHeaders =
    snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const today = new Date();
  const todayFormatted = `${today.getMonth() + 1}/${today.getDate()}/${today.getFullYear()}`;
  const addedRowIndices = new Set(records.map((r) => r.rowIndex));

  const appendedRows: OnlinePaymentRecord[] = records.map((soa, idx) => {
    const override = overridesByRowIndex?.[soa.rowIndex];
    const effectiveDueDate = override?.dueDate !== undefined ? override.dueDate : soa.dueDate;
    const effectiveAmountBeforeDue =
      override?.amountBeforeDue !== undefined ? override.amountBeforeDue : soa.amountBeforeDue;
    const effectiveTotalDue = override?.totalDue !== undefined ? override.totalDue : soa.totalDue;
    const effectivePayType =
      override?.payType !== undefined && override.payType.trim()
        ? override.payType.trim()
        : isOnlinePayMethod(soa.recommendedPayType)
        ? soa.recommendedPayType.trim()
        : 'Online';
    const effectiveStatus =
      override?.status !== undefined && override.status.trim()
        ? override.status.trim()
        : 'Pending';

    const payload = buildOnlinePaymentRecordPayload(soa, effectiveHeaders, actorUsername, override);
    const cells: Record<string, string> = {};
    for (const h of effectiveHeaders) {
      const val = payload[h];
      cells[h] = val !== undefined && val !== null ? String(val) : '';
    }
    const effectiveYear = normalizeYearValue(override?.targetYear?.trim() || soa.year);
    const effectiveMonth = normalizeMonthName(override?.targetMonth?.trim() || soa.month);
    return {
      rowIndex: startRowIndex + idx,
      soaId: soa.soaId,
      type: soa.type,
      year: effectiveYear,
      month: effectiveMonth,
      accountNo: soa.accountNo,
      payee: soa.payee,
      developer: soa.developer,
      dueDate: parseSheetDateToIso(effectiveDueDate) || effectiveDueDate,
      amountBeforeDue: parseMoneyString(effectiveAmountBeforeDue),
      totalDue: parseMoneyString(effectiveTotalDue),
      payType: effectivePayType,
      status: effectiveStatus,
      link: soa.link,
      dateAdded: todayFormatted,
      addedBy: actorUsername,
      cells,
    };
  });

  const soaAll = snapshot.soaAll.map((rec) => {
    if (!addedRowIndices.has(rec.rowIndex)) return rec;
    const override = overridesByRowIndex?.[rec.rowIndex];
    const st = override?.status?.trim() || 'Pending';
    return {
      ...rec,
      isInOnlinePayment: true,
      onlinePaymentStatus: st,
      lifecycleStatus: rec.hasRfp
        ? rec.lifecycleStatus
        : isPaidOnlineStatus(st)
        ? ('Paid Online (For Liquidation)' as SoaLifecycleStatus)
        : ('Queued Online' as SoaLifecycleStatus),
    };
  });
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    soaAll,
    soaWithoutRfp,
    onlinePaymentRows: [...snapshot.onlinePaymentRows, ...appendedRows],
    onlinePaymentHeaders: effectiveHeaders,
    onlinePaymentTabMissing: false,
    onlinePaymentHeadersEmpty: false,
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

export function patchSnapshotAfterUpdateOnlinePayment(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  rowIndex: number,
  updates: OnlinePaymentOverride,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot {
  const effectiveHeaders =
    snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const headerIndex = buildHeaderIndex(effectiveHeaders);

  const onlinePaymentRows = snapshot.onlinePaymentRows.map((row) => {
    if (row.rowIndex !== rowIndex) return row;

    const nextCells = { ...row.cells };
    const setCell = (aliases: string[], displayVal: string) => {
      const matched = findMatchedHeaderName(effectiveHeaders, headerIndex, aliases);
      if (matched) {
        nextCells[matched] = displayVal;
      }
    };

    const nextDueDate =
      updates.dueDate !== undefined
        ? parseSheetDateToIso(updates.dueDate) || updates.dueDate.trim()
        : row.dueDate;
    const nextAmountBeforeDue =
      updates.amountBeforeDue !== undefined
        ? parseMoneyString(updates.amountBeforeDue)
        : row.amountBeforeDue;
    const nextTotalDue =
      updates.totalDue !== undefined ? parseMoneyString(updates.totalDue) : row.totalDue;
    const nextPayType =
      updates.payType !== undefined ? updates.payType.trim() : row.payType;
    const nextStatus =
      updates.status !== undefined ? updates.status.trim() : row.status;

    if (updates.dueDate !== undefined) {
      setCell(ONLINE_PAYMENT_DUE_DATE_ALIASES, formatIsoDateForSheet(updates.dueDate));
    }
    if (updates.amountBeforeDue !== undefined) {
      setCell(ONLINE_PAYMENT_BEFORE_DUE_ALIASES, nextAmountBeforeDue);
    }
    if (updates.totalDue !== undefined) {
      setCell(ONLINE_PAYMENT_TOTAL_DUE_ALIASES, nextTotalDue);
    }
    if (updates.payType !== undefined) {
      setCell(ONLINE_PAYMENT_PAY_TYPE_ALIASES, nextPayType);
    }
    if (updates.status !== undefined) {
      setCell(ONLINE_PAYMENT_STATUS_ALIASES, nextStatus);
    }

    return {
      ...row,
      dueDate: nextDueDate,
      amountBeforeDue: nextAmountBeforeDue,
      totalDue: nextTotalDue,
      payType: nextPayType,
      status: nextStatus,
      cells: nextCells,
    };
  });

  const updatedRow = onlinePaymentRows.find((r) => r.rowIndex === rowIndex);
  let soaAll = snapshot.soaAll;
  if (updatedRow && updates.status !== undefined) {
    const movedToCheque = isMovedToChequeStatus(updatedRow.status);
    const idLow = updatedRow.soaId.trim().toLowerCase();
    soaAll = snapshot.soaAll.map((rec) => {
      const matched =
        (idLow && rec.soaId.trim().toLowerCase() === idLow) ||
        (normalizeAccountKey(rec.accountNo) === normalizeAccountKey(updatedRow.accountNo) &&
          rec.year === updatedRow.year &&
          rec.month.toLowerCase() === updatedRow.month.toLowerCase());
      if (!matched) return rec;
      if (movedToCheque) {
        const treatmentInfo = classifySoaBillingTreatment({
          type: rec.type,
          arrear: rec.arrear,
          currentDue: rec.currentDue,
          totalDue: rec.totalDue,
          isCancelled: rec.isCancelled,
        });
        return {
          ...rec,
          recommendedPayType: 'Cheque',
          isInOnlinePayment: false,
          onlinePaymentStatus: '',
          lifecycleStatus: rec.hasRfp
            ? rec.lifecycleStatus
            : resolveUnlinkedSoaLifecycleStatus(rec.isCancelled, treatmentInfo),
        };
      }
      return {
        ...rec,
        isInOnlinePayment: true,
        onlinePaymentStatus: updatedRow.status,
        lifecycleStatus: rec.hasRfp
          ? rec.lifecycleStatus
          : isOnlinePaymentRecordPaid(updatedRow)
          ? 'Paid Online (For Liquidation)'
          : 'Queued Online',
      };
    });
  }

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    soaAll,
    soaWithoutRfp: soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper),
    onlinePaymentRows,
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

/* ======================= RFP, CV, CHEQUE & OR OPERATIONS ======================= */

function todaySheetDate(): string {
  const d = new Date();
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
}

export function todayIsoDate(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate()
  ).padStart(2, '0')}`;
}

/**
 * Formats an RFP number in `YYYY-MM-NNNNNNN` (current year - 2-digit month - 7-digit number).
 * Auto-pads month to 2 digits and sequence to 7 digits when the user enters shorthand like `2026-12-123`.
 */
export function normalizeRfpNumberFormat(raw: string): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return '';
  const m = /^(\d{4})-(\d{1,2})-(\d{1,7})$/.exec(trimmed);
  if (m) {
    return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(7, '0')}`;
  }
  return trimmed;
}

export const PRF_SCHEDULE_SPREADSHEET_ID =
  '1M321Iz_6KMhUMzGKlWAu8fvIPeH3um3i3oH61SbA1bI';

/**
 * Computes the total attached fee amount for a single CreateRfpLineInput.
 */
export function getRfpLineFeeTotal(line: {
  attachedFees?: Array<{ amount?: string | number }>;
}): number {
  if (!line.attachedFees || line.attachedFees.length === 0) return 0;
  return Number(
    line.attachedFees
      .reduce((sum, f) => sum + Math.max(0, parseMoneyNumber(String(f.amount ?? '')) ?? 0), 0)
      .toFixed(2)
  );
}

/**
 * Computes the combined total (principal bill + attached fees) for a single CreateRfpLineInput.
 */
export function getRfpLineCombinedTotal(line: {
  amount?: string | number;
  attachedFees?: Array<{ amount?: string | number }>;
}): number {
  const base = parseMoneyNumber(String(line.amount ?? '')) ?? 0;
  return Number((base + getRfpLineFeeTotal(line)).toFixed(2));
}

/**
 * Creates a single or multi-account RFP batch in `RFP_Request`.
 * - If any line has `attachedFees` with `createNewSoa: true`, also auto-creates those fee SOA entries in `SOA`.
 * - Writes each attached fee (new or existing connected non-bill SOA) as its own `RFP_Request` row under the same RFP No so SOA List marks them RFP'd and totals match Billed Amount + Fees.
 * - If `sourceKind === 'online_liquidation'`, also updates linked `Online_Payment` rows to `RFP Created` and saves Online Receipts to `CV_OR`.
 */
export interface CreateRfpBatchArtifacts {
  rfpRecords: RfpRecord[];
  feeSoaEntries: Array<{ form: SoaFormValues; rowIndex: number }>;
  opUpdates: Array<{ rowIndex: number; override: OnlinePaymentOverride }>;
  cvOrRecords: CvOrRecord[];
}

export async function createRfpBatch(
  dbConfig: DatabaseConfig,
  payload: CreateRfpPayload,
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<{
  createdCount: number;
  startRowIndex: number;
  createdFeeSoaCount: number;
  createdArtifacts: CreateRfpBatchArtifacts;
}> {
  if (payload.lines.length === 0) {
    throw new Error('Select at least one SOA or Online Payment line before creating an RFP.');
  }

  const rfpHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const soaHeaders =
    snapshot.soaHeaders && snapshot.soaHeaders.length > 0
      ? snapshot.soaHeaders
      : Array.from(SOA_SHEET_HEADERS);

  const isOnlineLiq = payload.sourceKind === 'online_liquidation';
  const rfpDateSheet = formatIsoDateForSheet(payload.rfpDate) || todaySheetDate();
  const rfpDateIso = parseSheetDateToIso(payload.rfpDate) || todayIsoDate();
  const initialStatus = isOnlineLiq ? 'For Liquidation (CV Pending)' : 'RFP Processing';
  const rfpCategory = isOnlineLiq ? 'Online Liquidation' : 'Regular';
  const effectivePayType =
    payload.payType.trim() || (isOnlineLiq ? 'E-Banking' : 'Cheque');
  const isEbankingType = effectivePayType.toLowerCase().includes('ebanking') || effectivePayType.toLowerCase().includes('e-banking');
  const effectiveExpectedEbanking = isEbankingType ? (payload.expectedEbanking || '').trim() : '';

  const existingSoaIdSet = new Set<string>(
    (snapshot.soaAll || [])
      .map((s) => (s.soaId || '').trim().toUpperCase())
      .filter(Boolean)
  );
  const newFeeSoaRecords: Array<Record<string, string | number>> = [];
  const newFeeSoaForms: SoaFormValues[] = [];
  const createdFeeSummaryList: string[] = [];

  const buildRfpRowRecord = (rowInput: {
    soaId: string;
    accountNo: string;
    year: string;
    month: string;
    transactionType: string;
    biller: string;
    site: string;
    developer: string;
    submitted: string;
    link: string;
    dateFrom: string;
    dateTo: string;
    dueDate: string;
    consumption: string;
    amount: string;
  }): { sheetRecord: Record<string, string | number>; memoryBase: Omit<RfpRecord, 'rowIndex'> } => {
    const yearNum = Number(normalizeYearValue(rowInput.year));
    const normMonth = normalizeMonthName(rowInput.month);
    const normYear = normalizeYearValue(rowInput.year);
    const txType = rowInput.transactionType.trim() || 'Bills';
    const sheetRecord = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
      { aliases: ['Request ID', 'SOA ID', 'SOA_ID'], value: rowInput.soaId.trim() },
      { aliases: ['Account_No', 'Account No', 'AccountNo'], value: rowInput.accountNo.trim() },
      {
        aliases: ['Year', 'Billing Year'],
        value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : rowInput.year.trim(),
      },
      { aliases: ['Month', 'Billing Month'], value: normMonth },
      { aliases: ['Transaction Type'], value: txType },
      { aliases: ['Account Status'], value: 'Active' },
      { aliases: ['Biller', 'Payee'], value: rowInput.biller.trim() },
      { aliases: ['Site', 'Site Code'], value: rowInput.site.trim() },
      { aliases: ['Developer', 'Company'], value: rowInput.developer.trim() },
      { aliases: ['Type'], value: rfpCategory },
      {
        aliases: ['Submitted', 'Date Submitted'],
        value: formatIsoDateForSheet(rowInput.submitted),
      },
      { aliases: ['Link', 'Drive Folder Link'], value: rowInput.link.trim() },
      { aliases: ['Date From', 'From'], value: formatIsoDateForSheet(rowInput.dateFrom) },
      { aliases: ['Date To', 'To'], value: formatIsoDateForSheet(rowInput.dateTo) },
      { aliases: ['Due Date'], value: formatIsoDateForSheet(rowInput.dueDate) },
      { aliases: ['Consumption'], value: rowInput.consumption.trim() },
      { aliases: ['Pay Type', 'Payment Type'], value: effectivePayType },
      { aliases: ['RFP No', 'RFP ID'], value: payload.rfpNo.trim() },
      { aliases: ['RFP Date'], value: rfpDateSheet },
      { aliases: ['RFP Amount', 'Amount'], value: formatOptionalNumericForSheet(rowInput.amount) },
      { aliases: ['RFP Cancel'], value: '' },
      { aliases: ['RFP Status', 'Status'], value: initialStatus },
    ]);
    const memoryBase: Omit<RfpRecord, 'rowIndex'> = {
      requestId: rowInput.soaId.trim(),
      accountNo: rowInput.accountNo.trim(),
      year: normYear,
      month: normMonth,
      transactionType: txType,
      accountStatus: 'Active',
      biller: rowInput.biller.trim(),
      site: rowInput.site.trim(),
      developer: rowInput.developer.trim(),
      rfpCategory,
      submitted: parseSheetDateToIso(rowInput.submitted) || rowInput.submitted.trim(),
      link: rowInput.link.trim(),
      dateFrom: parseSheetDateToIso(rowInput.dateFrom) || rowInput.dateFrom.trim(),
      dateTo: parseSheetDateToIso(rowInput.dateTo) || rowInput.dateTo.trim(),
      dueDate: parseSheetDateToIso(rowInput.dueDate) || rowInput.dueDate.trim(),
      consumption: rowInput.consumption.trim(),
      payType: effectivePayType,
      rfpNo: payload.rfpNo.trim(),
      rfpDate: rfpDateIso,
      rfpAmount: parseMoneyString(rowInput.amount),
      rfpCancel: '',
      rfpStatus: initialStatus,
      cvNumber: '',
      cvDate: '',
      cvReceivedDate: '',
      paymentDate: '',
      expectedEbanking: effectiveExpectedEbanking,
      isCancelled: false,
      isOnlineLiquidation: isOnlineLiq,
    };
    return { sheetRecord, memoryBase };
  };

  const records: Array<Record<string, string | number>> = [];
  const rfpMemoryBases: Array<Omit<RfpRecord, 'rowIndex'>> = [];
  for (const line of payload.lines) {
    // 1. Primary bill / SOA line
    const builtPrimary = buildRfpRowRecord({
      soaId: line.soaId,
      accountNo: line.accountNo,
      year: line.year,
      month: line.month,
      transactionType: line.transactionType || 'Bills',
      biller: line.biller,
      site: line.site,
      developer: line.developer,
      submitted: line.submitted,
      link: line.link,
      dateFrom: line.dateFrom,
      dateTo: line.dateTo,
      dueDate: line.dueDate,
      consumption: line.consumption,
      amount: line.amount,
    });
    records.push(builtPrimary.sheetRecord);
    rfpMemoryBases.push(builtPrimary.memoryBase);

    // 2. Attached fees (either newly created SOA entries from Online -> RFP, or existing connected non-bill SOAs)
    const fees = line.attachedFees || [];
    for (const fee of fees) {
      const feeNum = parseMoneyNumber(fee.amount) ?? 0;
      if (feeNum <= 0) continue;
      const cleanFeeAmt = feeNum.toFixed(2);
      const feeType = (fee.type || '').trim() || 'Transaction Fee';

      let feeSoaId = (fee.existingSoaId || '').trim();
      if (fee.createNewSoa || !feeSoaId) {
        feeSoaId = generateManualSoaId(existingSoaIdSet, line.year, line.month);
        existingSoaIdSet.add(feeSoaId.toUpperCase());

        const feeSoaForm: SoaFormValues = {
          soaId: feeSoaId,
          type: feeType,
          year: line.year,
          month: normalizeMonthName(line.month),
          accountNo: line.accountNo,
          payee: line.biller,
          site: line.site,
          dateSubmitted: line.submitted || todayIsoDate(),
          link: fee.link || line.link,
          developer: line.developer,
          from: fee.dateFrom || line.dateFrom,
          to: fee.dateTo || line.dateTo,
          dueDate: fee.dueDate || line.dueDate,
          gracePeriod: '',
          consumption: '',
          arrear: '',
          currentDue: cleanFeeAmt,
          amountBeforeDue: cleanFeeAmt,
          totalDue: cleanFeeAmt,
        };
        newFeeSoaRecords.push(buildSoaRecordPayload(feeSoaForm, soaHeaders));
        newFeeSoaForms.push(feeSoaForm);
        createdFeeSummaryList.push(`${feeSoaId} (${feeType} ${formatPesoDisplay(cleanFeeAmt)})`);
      }

      const builtFee = buildRfpRowRecord({
        soaId: feeSoaId,
        accountNo: line.accountNo,
        year: line.year,
        month: line.month,
        transactionType: feeType,
        biller: line.biller,
        site: line.site,
        developer: line.developer,
        submitted: fee.submitted || line.submitted,
        link: fee.link || line.link,
        dateFrom: fee.dateFrom || line.dateFrom,
        dateTo: fee.dateTo || line.dateTo,
        dueDate: fee.dueDate || line.dueDate,
        consumption: '',
        amount: cleanFeeAmt,
      });
      records.push(builtFee.sheetRecord);
      rfpMemoryBases.push(builtFee.memoryBase);
    }
  }

  // Resolve linked Online_Payment rows upfront with per-row backfill patches
  // (backfills blank Payment Date / Actual Amount Paid / Payment Ref / Paid By / Fees from the tagging receipt input)
  const opHeadersWithNative = mergeOnlinePaymentHeadersWithNative(snapshot.onlinePaymentHeaders);
  const opEntriesToUpdate: Array<{
    row: OnlinePaymentRecord;
    override: OnlinePaymentOverride;
    patch: Record<string, string | number>;
    backfilledLabels: string[];
  }> = [];

  if (isOnlineLiq) {
    const seenOpRowIndices = new Set<number>();
    for (const line of payload.lines) {
      const matchedOp = line.onlinePaymentRowIndex
        ? snapshot.onlinePaymentRows.find((r) => r.rowIndex === line.onlinePaymentRowIndex)
        : snapshot.onlinePaymentRows.find(
            (r) =>
              !isMovedToChequeStatus(r.status) &&
              r.soaId.trim().toLowerCase() === line.soaId.trim().toLowerCase()
          );
      if (!matchedOp || seenOpRowIndices.has(matchedOp.rowIndex)) continue;
      seenOpRowIndices.add(matchedOp.rowIndex);

      const override: OnlinePaymentOverride = { status: 'RFP Created' };
      const backfilledLabels: string[] = [];

      const receiptDateInput = (line.onlineReceipt?.receiptDate || '').trim();
      if (!(matchedOp.paymentDate && matchedOp.paymentDate.trim()) && receiptDateInput) {
        override.paymentDate = receiptDateInput;
        backfilledLabels.push(`Payment Date=${receiptDateInput}`);
      }

      const fees = line.attachedFees || [];
      const txSum = fees
        .filter((f) => /transaction\s*fee/i.test(f.type || ''))
        .reduce((acc, f) => acc + (parseMoneyNumber(f.amount) ?? 0), 0);
      const trSum = fees
        .filter((f) => /transfer\s*fee/i.test(f.type || ''))
        .reduce((acc, f) => acc + (parseMoneyNumber(f.amount) ?? 0), 0);
      const totalAttachedFees = fees.reduce(
        (acc, f) => acc + (parseMoneyNumber(f.amount) ?? 0),
        0
      );

      // Actual Amount Paid on Online_Payment must ALWAYS be Principal Paid (excluding add-on fees),
      // because Transaction Fee / Transfer Fee are stored separately and summed into Total Paid.
      const linePrincipalStr = (line.amount || '').trim();
      let actualAmtInput = linePrincipalStr;
      if (!actualAmtInput) {
        const receiptRaw = (line.onlineReceipt?.amount || '').trim();
        const receiptNum = parseMoneyNumber(receiptRaw);
        if (receiptNum !== null && totalAttachedFees > 0 && receiptNum > totalAttachedFees) {
          actualAmtInput = (receiptNum - totalAttachedFees).toFixed(2);
        } else {
          actualAmtInput = receiptRaw;
        }
      }
      if (!(matchedOp.actualAmountPaid && matchedOp.actualAmountPaid.trim()) && actualAmtInput) {
        override.actualAmountPaid = actualAmtInput;
        backfilledLabels.push('Actual Amount Paid');
      }

      const refInput = (
        line.onlineReceipt?.receiptNo ||
        payload.onlinePaymentReceiptRef ||
        ''
      ).trim();
      if (!(matchedOp.paymentRef && matchedOp.paymentRef.trim()) && refInput) {
        override.paymentRef = refInput;
        backfilledLabels.push('Payment Ref');
      }

      if (!(matchedOp.paidBy && matchedOp.paidBy.trim()) && actorUsername.trim()) {
        override.paidBy = actorUsername.trim();
        backfilledLabels.push('Paid By');
      }

      if (!(matchedOp.transactionFee && matchedOp.transactionFee.trim()) && txSum > 0) {
        override.transactionFee = txSum.toFixed(2);
        backfilledLabels.push('Transaction Fee');
      }
      if (!(matchedOp.transferFee && matchedOp.transferFee.trim()) && trSum > 0) {
        override.transferFee = trSum.toFixed(2);
        backfilledLabels.push('Transfer Fee');
      }

      opEntriesToUpdate.push({
        row: matchedOp,
        override,
        patch: buildOnlinePaymentPatchRecord(override, opHeadersWithNative),
        backfilledLabels,
      });

      // Also propagate "RFP Created (Consolidated into <Month Year>)" to any stacked older Online_Payment rows
      // belonging to this consolidated latest row (keeping their Actual Amount Paid blank so totals never double-count).
      const consolidatedSiblings = findConsolidatedSiblingOnlineRows(
        matchedOp,
        snapshot.onlinePaymentRows,
        snapshot.accountEquivalenceMap
      );
      const parentLabel = `${normalizeMonthName(matchedOp.month)} ${normalizeYearValue(matchedOp.year)}`.trim();
      for (const sib of consolidatedSiblings) {
        if (seenOpRowIndices.has(sib.rowIndex)) continue;
        seenOpRowIndices.add(sib.rowIndex);
        const sibOverride: OnlinePaymentOverride = {
          status: parentLabel
            ? `RFP Created (Consolidated into ${parentLabel})`
            : 'RFP Created (Consolidated)',
        };
        opEntriesToUpdate.push({
          row: sib,
          override: sibOverride,
          patch: buildOnlinePaymentPatchRecord(sibOverride, opHeadersWithNative),
          backfilledLabels: [],
        });
      }
    }
  }
  const opRowsToUpdate: OnlinePaymentRecord[] = opEntriesToUpdate.map((e) => e.row);

  let startRowIndex = 2;
  let feeSoaStartRowIndex = 2;
  let cvOrStartRowIndex = 2;
  let createdCount = records.length;

  const overrideReasons = payload.lines
    .map((l) =>
      l.unpaidOverrideReason?.trim()
        ? `${l.accountNo} (${l.priorOnlineStatus || 'Pending'}): ${l.unpaidOverrideReason.trim()}`
        : ''
    )
    .filter(Boolean);
  const onlineReceiptLines = isOnlineLiq
    ? payload.lines
        .map((l) => l.onlineReceipt)
        .filter((r): r is EncodeOrEntryInput => Boolean(r && (r.receiptNo.trim() || r.receiptType.trim())))
    : [];
  const cvOrHeadersForCreate =
    snapshot.cvOrHeaders && snapshot.cvOrHeaders.length > 0
      ? snapshot.cvOrHeaders
      : Array.from(DEFAULT_CV_OR_HEADERS);
  const cvOrMemoryBasesForCreate: Array<Omit<CvOrRecord, 'rowIndex'>> = [];
  const cvOrRecordsForCreate =
    onlineReceiptLines.length > 0
      ? (() => {
          const headerIdx = buildHeaderIndex(cvOrHeadersForCreate);
          const hasDedicatedAcctCol =
            headerIdx.has('accountno') ||
            headerIdx.has('account_no') ||
            headerIdx.has('accountnumber');
          const hasDedicatedReceiptNoCol =
            headerIdx.has('receiptno') ||
            headerIdx.has('ornumber') ||
            headerIdx.has('referenceno');
          const devName = payload.lines[0]?.developer?.trim() || '';
          return onlineReceiptLines.map((r) => {
            const parts: string[] = [r.receiptType.trim() || 'Official Receipt'];
            if (!hasDedicatedReceiptNoCol && r.receiptNo.trim()) {
              parts.push(`#${r.receiptNo.trim()}`);
            }
            const metaParts: string[] = [];
            if (!hasDedicatedAcctCol && r.accountNo.trim()) {
              metaParts.push(`Acct ${r.accountNo.trim()}`);
            }
            if (r.amount.trim()) {
              const formattedAmt = formatPesoDisplay(r.amount);
              if (formattedAmt !== '—') metaParts.push(formattedAmt);
            }
            const packedReceiptType =
              metaParts.length > 0
                ? `${parts.join(' ')} (${metaParts.join(' · ')})`
                : parts.join(' ');
            const receiptDateIso = parseSheetDateToIso(r.receiptDate) || todayIsoDate();
            cvOrMemoryBasesForCreate.push({
              developer: devName,
              rfpNo: payload.rfpNo.trim(),
              cvNo: '',
              cvDate: '',
              receiptType: packedReceiptType,
              receiptDate: receiptDateIso,
              accountNo: r.accountNo.trim(),
              receiptNo: r.receiptNo.trim(),
              amount: parseMoneyString(r.amount),
            });
            return mapCanonicalFieldsToLiveHeaders(cvOrHeadersForCreate, [
              { aliases: ['Developer', 'Company'], value: devName },
              { aliases: ['RFP No', 'RFP_No', 'RFP ID'], value: payload.rfpNo.trim() },
              { aliases: ['CV No', 'CV Number', 'CV_No'], value: '' },
              { aliases: ['CV Date'], value: '' },
              { aliases: ['Receipt Type', 'OR Type', 'Receipt'], value: packedReceiptType },
              {
                aliases: ['Receipt Date', 'OR Date', 'Payment Date'],
                value: formatIsoDateForSheet(r.receiptDate) || todaySheetDate(),
              },
              { aliases: ['Account No', 'Account_No', 'AccountNo'], value: r.accountNo.trim() },
              { aliases: ['Receipt No', 'OR Number', 'Reference No'], value: r.receiptNo.trim() },
              {
                aliases: ['Amount', 'Receipt Amount'],
                value: formatOptionalNumericForSheet(r.amount),
              },
            ]);
          });
        })()
      : [];

  const onlineReceiptSummaryList = onlineReceiptLines
    .map((r) => `${r.accountNo}: ${r.receiptType} #${r.receiptNo}`.trim())
    .filter(Boolean);
  const onlineReceiptSuffix =
    onlineReceiptSummaryList.length > 0
      ? ` [Online Receipts: ${onlineReceiptSummaryList.join('; ')}]`
      : isOnlineLiq && payload.onlinePaymentReceiptRef?.trim()
      ? ` [Online Paid Confirmed · Receipt/Ref: ${payload.onlinePaymentReceiptRef.trim()}]`
      : '';
  const feeAuditSuffix =
    createdFeeSummaryList.length > 0
      ? ` [Auto-created Fee SOAs: ${createdFeeSummaryList.join('; ')}]`
      : '';
  const overrideAuditSuffix =
    (overrideReasons.length > 0 ? ` [Unpaid override: ${overrideReasons.join('; ')}]` : '') +
    onlineReceiptSuffix +
    feeAuditSuffix;

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    const rfpAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource: 'RFP & CV Disbursement',
      recordKey: payload.rfpNo.trim(),
      summary: `Created ${isOnlineLiq ? 'Online Liquidation' : 'Regular'} RFP ${payload.rfpNo.trim()} (${payload.lines.length} bill${payload.lines.length > 1 ? 's' : ''}, ${records.length} RFP row${records.length > 1 ? 's' : ''})${overrideAuditSuffix}`,
    });

    const urlKey = dbConfig.appsScriptUrl.trim();
    let executedAtomically = false;

    if (
      (newFeeSoaRecords.length > 0 || opEntriesToUpdate.length > 0 || cvOrRecordsForCreate.length > 0) &&
      !legacyMultiWriteUrls.has(urlKey)
    ) {
      try {
        const multiOps: Array<Record<string, unknown>> = [
          {
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
            headerRowIndex: 1,
            records,
            headers: rfpHeaders,
            auditMeta: rfpAuditMeta,
          },
        ];
        let feeOpIdx = -1;
        let cvOrOpIdx = -1;
        if (newFeeSoaRecords.length > 0) {
          feeOpIdx = multiOps.length;
          multiOps.push({
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.SOA,
            headerRowIndex: 1,
            records: newFeeSoaRecords,
            headers: soaHeaders,
            auditMeta: buildAuditMeta({
              actorUsername,
              moduleSource: 'RFP & CV Disbursement',
              recordKey: payload.rfpNo.trim(),
              summary: `Auto-created ${newFeeSoaRecords.length} fee SOA entry(ies) for RFP ${payload.rfpNo.trim()}: ${createdFeeSummaryList.join('; ')}`,
            }),
          });
        }
        if (opEntriesToUpdate.length > 0) {
          multiOps.push({
            op: 'batchUpdate',
            sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
            headerRowIndex: 1,
            headers: opHeadersWithNative,
            updates: opEntriesToUpdate.map((e) => ({
              rowIndex: e.row.rowIndex,
              record: e.patch,
              recordKey: e.row.soaId || e.row.accountNo,
              expectedKeyColumn: e.row.soaId ? 'SOA ID' : '',
              expectedKeyValue: e.row.soaId || '',
              summary: `Tagged Online_Payment ${e.row.soaId || e.row.accountNo} as RFP Created (${payload.rfpNo.trim()})${
                e.backfilledLabels.length > 0 ? ` [backfilled: ${e.backfilledLabels.join(', ')}]` : ''
              }`,
            })),
            auditMeta: buildAuditMeta({
              actorUsername,
              moduleSource: 'RFP & CV Disbursement',
              summary: `Tagged Online_Payment rows for ${payload.rfpNo.trim()}`,
            }),
          });
        }
        if (cvOrRecordsForCreate.length > 0) {
          cvOrOpIdx = multiOps.length;
          multiOps.push({
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
            headerRowIndex: 1,
            records: cvOrRecordsForCreate,
            headers: cvOrHeadersForCreate,
            createIfMissing: true,
            auditMeta: buildAuditMeta({
              actorUsername,
              moduleSource: 'RFP & CV Disbursement',
              recordKey: payload.rfpNo.trim(),
              summary: `Recorded ${cvOrRecordsForCreate.length} online payment receipt(s) into CV_OR for ${payload.rfpNo.trim()}`,
            }),
          });
        }
        const batchDeveloper =
          payload.lines.find((l) => l.developer && l.developer.trim())?.developer.trim() || '';
        const rfpGuard = {
          type: 'rfp_unique',
          rfpNo: payload.rfpNo.trim(),
          developer: batchDeveloper,
          allowExistingRfpNo: false,
          soaIds: payload.lines.map((l) => l.soaId).filter(Boolean),
          onlineSoaIds: opEntriesToUpdate.map((e) => e.row.soaId).filter(Boolean),
        };
        const multiRes = await appsScriptPost<{
          results?: Array<{ createdCount?: number; startRowIndex?: number }>;
        }>(dbConfig.appsScriptUrl, {
          action: 'opsMultiWrite',
          spreadsheetId,
          auditMeta: rfpAuditMeta,
          concurrencyGuard: rfpGuard,
          operations: multiOps,
        });
        const firstRes = multiRes.results?.[0];
        startRowIndex = firstRes?.startRowIndex ?? 2;
        createdCount = firstRes?.createdCount ?? records.length;
        if (feeOpIdx >= 0) feeSoaStartRowIndex = multiRes.results?.[feeOpIdx]?.startRowIndex ?? 2;
        if (cvOrOpIdx >= 0) cvOrStartRowIndex = multiRes.results?.[cvOrOpIdx]?.startRowIndex ?? 2;
        executedAtomically = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('Unsupported operational action: opsMultiWrite')) {
          legacyMultiWriteUrls.add(urlKey);
        } else {
          throw err;
        }
      }
    }

    if (!executedAtomically) {
      const batchDeveloper =
        payload.lines.find((l) => l.developer && l.developer.trim())?.developer.trim() || '';
      const res = await appsScriptPost<{ createdCount: number; startRowIndex?: number }>(
        dbConfig.appsScriptUrl,
        {
          action: 'opsBatchAppendRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
          headerRowIndex: 1,
          records,
          headers: rfpHeaders,
          concurrencyGuard: {
            type: 'rfp_unique',
            rfpNo: payload.rfpNo.trim(),
            developer: batchDeveloper,
            allowExistingRfpNo: false,
            soaIds: payload.lines.map((l) => l.soaId).filter(Boolean),
            onlineSoaIds: opEntriesToUpdate.map((e) => e.row.soaId).filter(Boolean),
          },
          auditMeta: rfpAuditMeta,
        }
      );
      startRowIndex = res.startRowIndex ?? 2;
      createdCount = res.createdCount ?? records.length;

      if (newFeeSoaRecords.length > 0) {
        const feeRes = await appsScriptPost<{ startRowIndex?: number }>(dbConfig.appsScriptUrl, {
          action: 'opsBatchAppendRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.SOA,
          headerRowIndex: 1,
          records: newFeeSoaRecords,
          headers: soaHeaders,
          auditMeta: buildAuditMeta({
            actorUsername,
            moduleSource: 'RFP & CV Disbursement',
            recordKey: payload.rfpNo.trim(),
            summary: `Auto-created ${newFeeSoaRecords.length} fee SOA entry(ies) for RFP ${payload.rfpNo.trim()}: ${createdFeeSummaryList.join('; ')}`,
          }),
        });
        feeSoaStartRowIndex = feeRes.startRowIndex ?? 2;
      }

      if (opEntriesToUpdate.length > 0) {
        await appsScriptPost(dbConfig.appsScriptUrl, {
          action: 'opsBatchUpdateRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          headerRowIndex: 1,
          headers: opHeadersWithNative,
          updates: opEntriesToUpdate.map((e) => ({
            rowIndex: e.row.rowIndex,
            record: e.patch,
            recordKey: e.row.soaId || e.row.accountNo,
            expectedKeyColumn: e.row.soaId ? 'SOA ID' : '',
            expectedKeyValue: e.row.soaId || '',
            summary: `Tagged Online_Payment ${e.row.soaId || e.row.accountNo} as RFP Created (${payload.rfpNo.trim()})${
              e.backfilledLabels.length > 0 ? ` [backfilled: ${e.backfilledLabels.join(', ')}]` : ''
            }`,
          })),
          auditMeta: buildAuditMeta({
            actorUsername,
            moduleSource: 'RFP & CV Disbursement',
            summary: `Tagged Online_Payment rows for ${payload.rfpNo.trim()}`,
          }),
        });
      }

      if (cvOrRecordsForCreate.length > 0) {
        const cvOrRes = await appsScriptPost<{ startRowIndex?: number }>(dbConfig.appsScriptUrl, {
          action: 'opsBatchAppendRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
          headerRowIndex: 1,
          records: cvOrRecordsForCreate,
          headers: cvOrHeadersForCreate,
          createIfMissing: true,
          auditMeta: buildAuditMeta({
            actorUsername,
            moduleSource: 'RFP & CV Disbursement',
            recordKey: payload.rfpNo.trim(),
            summary: `Recorded ${cvOrRecordsForCreate.length} online payment receipt(s) into CV_OR for ${payload.rfpNo.trim()}`,
          }),
        });
        cvOrStartRowIndex = cvOrRes.startRowIndex ?? 2;
      }
    }
  } else {
    throw new Error('Creating an RFP requires Apps Script Bridge mode.');
  }

  if (isOnlineLiq && opRowsToUpdate.length > 0) {
    recordOnlinePriorStatuses(
      payload.rfpNo.trim(),
      opRowsToUpdate.map((r) => ({
        soaId: r.soaId,
        accountNo: r.accountNo,
        priorStatus: r.status || 'Pending',
      }))
    );
  }

  invalidateBillingSnapshotCache();
  return {
    createdCount,
    startRowIndex,
    createdFeeSoaCount: newFeeSoaRecords.length,
    createdArtifacts: {
      rfpRecords: rfpMemoryBases.map((base, idx) => ({ ...base, rowIndex: startRowIndex + idx })),
      feeSoaEntries: newFeeSoaForms.map((form, idx) => ({
        form,
        rowIndex: feeSoaStartRowIndex + idx,
      })),
      opUpdates: opEntriesToUpdate.map((e) => ({
        rowIndex: e.row.rowIndex,
        override: e.override,
      })),
      cvOrRecords: cvOrMemoryBasesForCreate.map((base, idx) => ({
        ...base,
        rowIndex: cvOrStartRowIndex + idx,
      })),
    },
  };
}

/**
 * Moves a previously tagged Online Payment back to a Regular Cheque payment so it reappears
 * in Regular SOA RFP eligibility.
 */
export async function moveOnlinePaymentToCheque(
  dbConfig: DatabaseConfig,
  onlineRow: OnlinePaymentRecord,
  liveHeaders: string[],
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<void> {
  const effectiveHeaders =
    liveHeaders && liveHeaders.length > 0
      ? liveHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const patchRecord = buildOnlinePaymentPatchRecord(
    { payType: 'Cheque', status: 'Moved to Cheque' },
    effectiveHeaders
  );

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsUpdateRow',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
      headerRowIndex: 1,
      rowIndex: onlineRow.rowIndex,
      record: patchRecord,
      ...(onlineRow.soaId
        ? { expectedKeyColumn: 'SOA ID', expectedKeyValue: onlineRow.soaId }
        : {}),
      auditMeta: buildAuditMeta({
        actorUsername,
        recordKey: onlineRow.soaId || onlineRow.accountNo,
        summary: `Moved Online Payment ${onlineRow.soaId || onlineRow.accountNo} back to Regular Cheque`,
      }),
    });
  } else {
    await updateOnlinePaymentRecord(
      dbConfig,
      onlineRow,
      { payType: 'Cheque', status: 'Moved to Cheque' },
      effectiveHeaders,
      spreadsheetId
    );
  }

  invalidateBillingSnapshotCache();
}

/**
 * Resolves an E-Banking lookup entry by Account Name, Alias/Remark, or Account Number.
 * Ensures Account Name display stays consistent across both new and legacy rows.
 */
export function resolveEbankingLookup(
  lookups: EBankingLookupEntry[] | undefined,
  rawValue: string | undefined
): EBankingLookupEntry | undefined {
  const q = (rawValue || '').trim().toLowerCase();
  if (!q || !lookups || lookups.length === 0) return undefined;
  return lookups.find(
    (e) =>
      e.accountName.trim().toLowerCase() === q ||
      e.remark.trim().toLowerCase() === q ||
      normalizeAccountKey(e.accountNo) === normalizeAccountKey(q)
  );
}

export function ensureDateReceivedHeader(headers: string[]): string[] {
  const idx = buildHeaderIndex(headers);
  if (
    idx.has('datereceived') ||
    idx.has('cvdatereceived') ||
    idx.has('cvreceiveddate') ||
    idx.has('receiveddate')
  ) {
    return headers;
  }
  return [...headers, 'Date Received'];
}

/**
 * Accounting releases / receives CV & Cheque for a Regular (non-online) RFP batch -> tags SOA as `Cheque Released`.
 * Writes CV Number, CV Date, and Date Received (auto-appends `Date Received` header safely if missing).
 */
export async function releaseCvAndCheque(
  dbConfig: DatabaseConfig,
  group: RfpBatchGroup,
  cvNumber: string,
  cvDate: string,
  dateReceived: string,
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  chequeMeta?: { chequeNo?: string; chequeDate?: string }
): Promise<void> {
  const baseHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  let rfpHeaders = ensureDateReceivedHeader(baseHeaders);
  const cleanChequeNo = (chequeMeta?.chequeNo || '').trim();
  const cleanChequeDate = chequeMeta?.chequeDate ? formatIsoDateForSheet(chequeMeta.chequeDate) : '';
  if (cleanChequeNo && !rfpHeaders.some((h) => h.trim().toLowerCase() === 'cheque no')) {
    rfpHeaders = [...rfpHeaders, 'Cheque No'];
  }
  if (cleanChequeDate && !rfpHeaders.some((h) => h.trim().toLowerCase() === 'cheque date')) {
    rfpHeaders = [...rfpHeaders, 'Cheque Date'];
  }
  const cvDateFormatted = formatIsoDateForSheet(cvDate) || todaySheetDate();
  const dateReceivedFormatted = formatIsoDateForSheet(dateReceived) || cvDateFormatted;

  const patch = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
    { aliases: ['CV Number', 'CV No', 'CV_No'], value: cvNumber.trim() },
    { aliases: ['CV Date'], value: cvDateFormatted },
    {
      aliases: ['Date Received', 'CV Date Received', 'CV Received Date', 'Received Date'],
      value: dateReceivedFormatted,
    },
    { aliases: ['RFP Status', 'Status'], value: 'Cheque Released' },
    ...(cleanChequeNo ? [{ aliases: ['Cheque No', 'Check No'], value: cleanChequeNo }] : []),
    ...(cleanChequeDate ? [{ aliases: ['Cheque Date', 'Check Date'], value: cleanChequeDate }] : []),
  ]);

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsBatchUpdateRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      headerRowIndex: 1,
      headers: rfpHeaders,
      updates: group.rows.map((r) => ({
        rowIndex: r.rowIndex,
        record: patch,
        recordKey: `${group.rfpNo} / ${r.accountNo}`,
        expectedKeyColumn: r.rfpNo ? 'RFP No' : '',
        expectedKeyValue: r.rfpNo || '',
        summary: `Received CV ${cvNumber.trim()} (CV Date ${cvDate}, Received ${dateReceived || cvDate}) for ${group.rfpNo} (${r.accountNo})`,
      })),
      auditMeta: buildAuditMeta({
        actorUsername,
        moduleSource: 'RFP & CV Disbursement',
        recordKey: group.rfpNo,
        summary: `Received CV ${cvNumber.trim()} & Cheque for ${group.rfpNo}`,
      }),
    });
  } else {
    throw new Error('CV & Cheque batch releasing requires Apps Script Bridge mode.');
  }

  invalidateBillingSnapshotCache();
}

/**
 * Accounting releases / receives CV ONLY (no cheque) for an Online Payment Liquidation RFP ->
 * writes CV Number, CV Date, and Date Received, tags RFP & SOA as `Paid & Liquidated`,
 * and updates linked `Online_Payment` rows.
 */
export async function releaseOnlineLiquidationCv(
  dbConfig: DatabaseConfig,
  group: RfpBatchGroup,
  cvNumber: string,
  cvDate: string,
  dateReceived: string,
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<void> {
  const baseHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const rfpHeaders = ensureDateReceivedHeader(baseHeaders);
  const cvDateFormatted = formatIsoDateForSheet(cvDate) || todaySheetDate();
  const dateReceivedFormatted = formatIsoDateForSheet(dateReceived) || cvDateFormatted;

  const patch = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
    { aliases: ['CV Number', 'CV No', 'CV_No'], value: cvNumber.trim() },
    { aliases: ['CV Date'], value: cvDateFormatted },
    {
      aliases: ['Date Received', 'CV Date Received', 'CV Received Date', 'Received Date'],
      value: dateReceivedFormatted,
    },
    { aliases: ['Payment Date'], value: dateReceivedFormatted },
    { aliases: ['RFP Status', 'Status'], value: 'Paid & Liquidated' },
  ]);

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    const rfpUpdates = group.rows.map((r) => ({
      rowIndex: r.rowIndex,
      record: patch,
      recordKey: `${group.rfpNo} / ${r.accountNo}`,
      expectedKeyColumn: r.rfpNo ? 'RFP No' : '',
      expectedKeyValue: r.rfpNo || '',
      summary: `Received Online Liquidation CV ${cvNumber.trim()} (CV Date ${cvDate}, Received ${dateReceived || cvDate}) for ${group.rfpNo} (${r.accountNo})`,
    }));
    const rfpAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource: 'RFP & CV Disbursement',
      recordKey: group.rfpNo,
      summary: `Received Online Liquidation CV ${cvNumber.trim()} for ${group.rfpNo}`,
    });

    const reqIds = new Set(group.rows.map((r) => r.requestId.trim().toLowerCase()).filter(Boolean));
    const primaryOpRows = snapshot.onlinePaymentRows.filter(
      (op) =>
        !isMovedToChequeStatus(op.status) &&
        op.soaId &&
        reqIds.has(op.soaId.trim().toLowerCase())
    );
    const seenOpRowIdx = new Set(primaryOpRows.map((op) => op.rowIndex));
    const siblingOpEntries: Array<{ op: OnlinePaymentRecord; targetLabel: string }> = [];
    for (const parent of primaryOpRows) {
      const parentLabel = `${normalizeMonthName(parent.month)} ${normalizeYearValue(parent.year)}`.trim();
      const sibs = findConsolidatedSiblingOnlineRows(
        parent,
        snapshot.onlinePaymentRows,
        snapshot.accountEquivalenceMap
      );
      for (const sib of sibs) {
        if (seenOpRowIdx.has(sib.rowIndex)) continue;
        seenOpRowIdx.add(sib.rowIndex);
        siblingOpEntries.push({ op: sib, targetLabel: parentLabel });
      }
    }
    const linkedOpRows = [...primaryOpRows, ...siblingOpEntries.map((e) => e.op)];
    const opHeaders =
      snapshot.onlinePaymentHeaders.length > 0
        ? snapshot.onlinePaymentHeaders
        : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
    const opPatch =
      primaryOpRows.length > 0
        ? buildOnlinePaymentPatchRecord({ status: 'Paid & Liquidated' }, opHeaders)
        : null;
    const opUpdates = [
      ...primaryOpRows.map((op) => ({
        rowIndex: op.rowIndex,
        record: opPatch,
        recordKey: op.soaId || op.accountNo,
        expectedKeyColumn: op.soaId ? 'SOA ID' : '',
        expectedKeyValue: op.soaId || '',
        summary: `Marked Online_Payment ${op.soaId || op.accountNo} as Paid & Liquidated (CV ${cvNumber.trim()})`,
      })),
      ...siblingOpEntries.map(({ op, targetLabel }) => {
        const sibStatus = targetLabel
          ? `Paid & Liquidated (Consolidated into ${targetLabel})`
          : 'Paid & Liquidated (Consolidated)';
        return {
          rowIndex: op.rowIndex,
          record: buildOnlinePaymentPatchRecord({ status: sibStatus }, opHeaders),
          recordKey: op.soaId || op.accountNo,
          expectedKeyColumn: op.soaId ? 'SOA ID' : '',
          expectedKeyValue: op.soaId || '',
          summary: `Marked stacked Online_Payment ${op.soaId || op.accountNo} as ${sibStatus} (CV ${cvNumber.trim()})`,
        };
      }),
    ];
    const opAuditMeta = buildAuditMeta({
      actorUsername,
      moduleSource: 'RFP & CV Disbursement',
      summary: `Marked Online_Payment rows Paid & Liquidated for ${group.rfpNo}`,
    });

    const urlKey = dbConfig.appsScriptUrl.trim();
    let executedAtomically = false;
    if (linkedOpRows.length > 0 && !legacyMultiWriteUrls.has(urlKey)) {
      try {
        await appsScriptPost(dbConfig.appsScriptUrl, {
          action: 'opsMultiWrite',
          spreadsheetId,
          auditMeta: rfpAuditMeta,
          operations: [
            {
              op: 'batchUpdate',
              sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
              headerRowIndex: 1,
              headers: rfpHeaders,
              updates: rfpUpdates,
              auditMeta: rfpAuditMeta,
            },
            {
              op: 'batchUpdate',
              sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
              headerRowIndex: 1,
              updates: opUpdates,
              auditMeta: opAuditMeta,
            },
          ],
        });
        executedAtomically = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('Unsupported operational action: opsMultiWrite')) {
          legacyMultiWriteUrls.add(urlKey);
        } else {
          throw err;
        }
      }
    }

    if (!executedAtomically) {
      await appsScriptPost(dbConfig.appsScriptUrl, {
        action: 'opsBatchUpdateRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
        headerRowIndex: 1,
        headers: rfpHeaders,
        updates: rfpUpdates,
        auditMeta: rfpAuditMeta,
      });

      if (linkedOpRows.length > 0) {
        await appsScriptPost(dbConfig.appsScriptUrl, {
          action: 'opsBatchUpdateRows',
          spreadsheetId,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          headerRowIndex: 1,
          updates: opUpdates,
          auditMeta: opAuditMeta,
        });
      }
    }
  } else {
    throw new Error('Online Liquidation CV releasing requires Apps Script Bridge mode.');
  }

  invalidateBillingSnapshotCache();
}

/**
 * Encodes one or multiple Official Receipts / Receipts into `CV_OR` for a Regular RFP & CV,
 * then updates `RFP_Request` rows (`Payment Date`, `RFP Status = 'Paid'`) so the SOAs are tagged `Paid`.
 */
export async function encodeCvOrReceipts(
  dbConfig: DatabaseConfig,
  group: RfpBatchGroup,
  receipts: EncodeOrEntryInput[],
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<{
  createdCount: number;
  startRowIndex: number;
  latestReceiptDate: string;
  createdCvOrRecords: CvOrRecord[];
}> {
  if (receipts.length === 0) {
    throw new Error('Add at least one Official Receipt or payment receipt before saving.');
  }
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Encoding OR / Receipts requires Apps Script Bridge mode.');
  }

  const cvOrHeaders =
    snapshot.cvOrHeaders && snapshot.cvOrHeaders.length > 0
      ? snapshot.cvOrHeaders
      : Array.from(DEFAULT_CV_OR_HEADERS);
  const headerIdx = buildHeaderIndex(cvOrHeaders);
  const hasDedicatedAcctCol =
    headerIdx.has('accountno') || headerIdx.has('account_no') || headerIdx.has('accountnumber');
  const hasDedicatedReceiptNoCol =
    headerIdx.has('receiptno') || headerIdx.has('ornumber') || headerIdx.has('referenceno');

  const cvOrMemoryBases: Array<Omit<CvOrRecord, 'rowIndex'>> = [];
  const records = receipts.map((r) => {
    // Pack account & receipt reference cleanly into Receipt Type when live CV_OR uses the compact 6-column schema (A:F)
    const parts: string[] = [r.receiptType.trim() || 'Official Receipt'];
    if (!hasDedicatedReceiptNoCol && r.receiptNo.trim()) {
      parts.push(`#${r.receiptNo.trim()}`);
    }
    const metaParts: string[] = [];
    if (!hasDedicatedAcctCol && r.accountNo.trim()) {
      metaParts.push(`Acct ${r.accountNo.trim()}`);
    }
    if (r.amount.trim()) {
      const formattedAmt = formatPesoDisplay(r.amount);
      if (formattedAmt !== '—') metaParts.push(formattedAmt);
    }
    const packedReceiptType =
      metaParts.length > 0 ? `${parts.join(' ')} (${metaParts.join(' · ')})` : parts.join(' ');
    const receiptDateIso = parseSheetDateToIso(r.receiptDate) || todayIsoDate();

    cvOrMemoryBases.push({
      developer: group.developer,
      rfpNo: group.rfpNo,
      cvNo: group.cvNumber,
      cvDate: parseSheetDateToIso(group.cvDate) || group.cvDate,
      receiptType: packedReceiptType,
      receiptDate: receiptDateIso,
      accountNo: r.accountNo.trim(),
      receiptNo: r.receiptNo.trim(),
      amount: parseMoneyString(r.amount),
    });

    return mapCanonicalFieldsToLiveHeaders(cvOrHeaders, [
      { aliases: ['Developer', 'Company'], value: group.developer },
      { aliases: ['RFP No', 'RFP_No', 'RFP ID'], value: group.rfpNo },
      { aliases: ['CV No', 'CV Number', 'CV_No'], value: group.cvNumber },
      { aliases: ['CV Date'], value: formatIsoDateForSheet(group.cvDate) },
      { aliases: ['Receipt Type', 'OR Type', 'Receipt'], value: packedReceiptType },
      {
        aliases: ['Receipt Date', 'OR Date', 'Payment Date'],
        value: formatIsoDateForSheet(r.receiptDate) || todaySheetDate(),
      },
      { aliases: ['Account No', 'Account_No', 'AccountNo'], value: r.accountNo.trim() },
      { aliases: ['Receipt No', 'OR Number', 'Reference No'], value: r.receiptNo.trim() },
      { aliases: ['Amount', 'Receipt Amount'], value: formatOptionalNumericForSheet(r.amount) },
    ]);
  });

  const latestReceiptDate =
    receipts
      .map((r) => parseSheetDateToIso(r.receiptDate) || r.receiptDate)
      .filter(Boolean)
      .sort()
      .slice(-1)[0] || todayIsoDate();
  const rfpHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const rfpPatch = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
    { aliases: ['Payment Date'], value: formatIsoDateForSheet(latestReceiptDate) },
    { aliases: ['RFP Status', 'Status'], value: 'Paid' },
  ]);

  const cvOrAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement',
    recordKey: `${group.rfpNo} / ${group.cvNumber}`,
    summary: `Encoded ${records.length} receipt(s) into CV_OR for ${group.rfpNo} (CV ${group.cvNumber})`,
  });
  const rfpPaidUpdates = group.rows.map((r) => ({
    rowIndex: r.rowIndex,
    record: rfpPatch,
    recordKey: `${group.rfpNo} / ${r.accountNo}`,
    expectedKeyColumn: r.rfpNo ? 'RFP No' : '',
    expectedKeyValue: r.rfpNo || '',
    summary: `Marked ${group.rfpNo} (${r.accountNo}) Paid after OR encoding`,
  }));
  const rfpPaidAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement',
    recordKey: group.rfpNo,
    summary: `Tagged ${group.rfpNo} as Paid after OR encoding`,
  });

  const urlKey = dbConfig.appsScriptUrl.trim();
  let createdCount = records.length;
  let startRowIndex = 2;
  let executedAtomically = false;

  if (!legacyMultiWriteUrls.has(urlKey)) {
    try {
      const multiRes = await appsScriptPost<{
        results?: Array<{ createdCount?: number; startRowIndex?: number }>;
      }>(dbConfig.appsScriptUrl, {
        action: 'opsMultiWrite',
        spreadsheetId,
        auditMeta: cvOrAuditMeta,
        operations: [
          {
            op: 'batchAppend',
            sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
            headerRowIndex: 1,
            records,
            headers: cvOrHeaders,
            createIfMissing: true,
            auditMeta: cvOrAuditMeta,
          },
          {
            op: 'batchUpdate',
            sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
            headerRowIndex: 1,
            updates: rfpPaidUpdates,
            auditMeta: rfpPaidAuditMeta,
          },
        ],
      });
      createdCount = multiRes.results?.[0]?.createdCount ?? records.length;
      startRowIndex = multiRes.results?.[0]?.startRowIndex ?? 2;
      executedAtomically = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('Unsupported operational action: opsMultiWrite')) {
        legacyMultiWriteUrls.add(urlKey);
      } else {
        throw err;
      }
    }
  }

  if (!executedAtomically) {
    const res = await appsScriptPost<{ createdCount: number; startRowIndex?: number }>(
      dbConfig.appsScriptUrl,
      {
        action: 'opsBatchAppendRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
        headerRowIndex: 1,
        records,
        headers: cvOrHeaders,
        createIfMissing: true,
        auditMeta: cvOrAuditMeta,
      }
    );
    createdCount = res.createdCount ?? records.length;
    startRowIndex = res.startRowIndex ?? 2;

    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsBatchUpdateRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      headerRowIndex: 1,
      updates: rfpPaidUpdates,
      auditMeta: rfpPaidAuditMeta,
    });
  }

  invalidateBillingSnapshotCache();
  return {
    createdCount,
    startRowIndex,
    latestReceiptDate,
    createdCvOrRecords: cvOrMemoryBases.map((base, idx) => ({
      ...base,
      rowIndex: startRowIndex + idx,
    })),
  };
}

/**
 * Cancels an RFP batch in `RFP_Request` (`RFP Cancel` = timestamped actor + reason, `RFP Status = 'Cancelled'`).
 * All linked SOAs automatically return to "Without RFP" for re-processing.
 * If the cancelled RFP was an Online Liquidation RFP, linked `Online_Payment` rows tagged `RFP Created`
 * or `Paid & Liquidated` are also reverted back to `Paid` so they can be re-processed cleanly.
 */
export async function cancelRfpBatch(
  dbConfig: DatabaseConfig,
  group: RfpBatchGroup,
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  cancelReason = '',
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<{
  cancelStamp: string;
  onlineRestores: Array<{ rowIndex: number; restoreStatus: string }>;
  createdOnlineRows: OnlinePaymentRecord[];
}> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Cancelling an RFP requires Apps Script Bridge mode.');
  }
  const rfpHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const trimmedReason = cancelReason.trim();
  const cancelStamp = `Cancelled (${todayIsoDate()} by ${actorUsername})${
    trimmedReason ? `: ${trimmedReason}` : ''
  }`;

  const patch = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
    { aliases: ['RFP Cancel', 'Cancel'], value: cancelStamp },
    { aliases: ['RFP Status', 'Status'], value: 'Cancelled' },
  ]);

  const rfpCancelUpdates = group.rows.map((r) => ({
    rowIndex: r.rowIndex,
    record: patch,
    recordKey: `${group.rfpNo} / ${r.accountNo}`,
    expectedKeyColumn: r.rfpNo ? 'RFP No' : '',
    expectedKeyValue: r.rfpNo || '',
    summary: `Cancelled RFP ${group.rfpNo} (${r.accountNo})${trimmedReason ? ` — ${trimmedReason}` : ''}`,
  }));
  const rfpCancelAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement',
    actionType: 'CANCEL',
    recordKey: group.rfpNo,
    summary: `Cancelled RFP ${group.rfpNo}${trimmedReason ? `: ${trimmedReason}` : ''}`,
  });

  const cancelImpact = previewCancelRfpImpact(group, snapshot);
  const onlineRestores = cancelImpact.onlineRestores;
  const onlineRequeues = cancelImpact.onlineRequeues;
  const linkedOpRows = onlineRestores.map((item) => item.op);

  const opHeaders =
    snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const opUnlockUpdates = onlineRestores.map(({ op, restoreStatus }) => ({
    rowIndex: op.rowIndex,
    record: buildOnlinePaymentPatchRecord({ status: restoreStatus }, opHeaders),
    recordKey: op.soaId || op.accountNo,
    expectedKeyColumn: op.soaId ? 'SOA ID' : '',
    expectedKeyValue: op.soaId || '',
    summary: `Returned Online_Payment ${op.soaId || op.accountNo} to ${restoreStatus} after cancelling ${group.rfpNo}`,
  }));
  const opUnlockAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement',
    actionType: 'CANCEL',
    recordKey: group.rfpNo,
    summary: `Restored Online_Payment rows (${cancelImpact.groupedOnlineRestores.map((g) => `${g.count} -> ${g.restoreStatus}`).join(', ') || 'none'}) after cancelling ${group.rfpNo}`,
  });

  // Build Online_Payment re-queue rows for cancelled Online/PRF RFPs (e.g., promoted MIG-* PRF RFPs)
  // that had no Online_Payment entry so they return to Paid Online (For Liquidation) instead of Cheque.
  const opRequeuePayloads: Array<Record<string, string | number>> = [];
  const opRequeueMemoryBases: Omit<OnlinePaymentRecord, 'rowIndex'>[] = [];
  for (const item of onlineRequeues) {
    const r = item.rfpRow;
    const baseSoa: SoaRecord = item.soa || {
      rowIndex: 0,
      soaId: r.requestId || '',
      type: r.transactionType || 'Bills',
      year: r.year,
      month: r.month,
      accountNo: r.accountNo,
      payee: r.biller,
      site: r.site,
      developer: r.developer,
      dateSubmitted: r.submitted,
      dateCreated: '',
      from: r.dateFrom,
      to: r.dateTo,
      dueDate: r.dueDate,
      gracePeriod: '',
      consumption: r.consumption,
      arrear: '',
      currentDue: '',
      amountBeforeDue: '',
      totalDue: r.rfpAmount,
      link: r.link,
      recommendedPayType: r.payType || 'PRF',
      hasRfp: false,
      matchedRfpRef: null,
      matchedCvNo: null,
      isInOnlinePayment: false,
      onlinePaymentStatus: '',
      isCancelled: false,
      billingTreatment: 'standard',
      requiresDisbursement: true,
      advanceDepositAmount: 0,
      advanceApplied: 0,
      creditRemaining: 0,
      lifecycleStatus: 'Paid Online (For Liquidation)',
    };
    const effectivePayType = r.payType || group.payType || 'PRF';
    const basePayload = buildOnlinePaymentRecordPayload(baseSoa, opHeaders, actorUsername, {
      status: item.restoreStatus,
      payType: effectivePayType,
      totalDue: r.rfpAmount || baseSoa.totalDue,
    });
    const extraPatch = buildOnlinePaymentPatchRecord(
      {
        status: item.restoreStatus,
        paymentDate: item.paymentDate || undefined,
        actualAmountPaid: r.rfpAmount || baseSoa.totalDue || undefined,
      },
      opHeaders
    );
    const mergedPayload = { ...basePayload, ...extraPatch };
    opRequeuePayloads.push(mergedPayload);
    const cells: Record<string, string> = {};
    for (const [k, v] of Object.entries(mergedPayload)) {
      cells[k] = String(v ?? '');
    }
    opRequeueMemoryBases.push({
      soaId: baseSoa.soaId,
      type: baseSoa.type,
      year: baseSoa.year,
      month: baseSoa.month,
      accountNo: baseSoa.accountNo,
      payee: baseSoa.payee,
      developer: baseSoa.developer,
      dueDate: baseSoa.dueDate,
      amountBeforeDue: baseSoa.amountBeforeDue,
      totalDue: r.rfpAmount || baseSoa.totalDue,
      payType: effectivePayType,
      link: baseSoa.link,
      status: item.restoreStatus,
      dateAdded: todayIsoDate(),
      addedBy: actorUsername,
      paymentDate: item.paymentDate,
      actualAmountPaid: r.rfpAmount || baseSoa.totalDue,
      transactionFee: '',
      transferFee: '',
      paymentRef: '',
      paidBy: '',
      sourceFund: '',
      paymentRemarks: `Re-queued from cancelled Online/PRF RFP ${group.rfpNo}`,
      cells,
    });
  }
  const opRequeueAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement',
    actionType: 'CREATE',
    recordKey: group.rfpNo,
    summary: `Re-queued ${opRequeuePayloads.length} Online/PRF bill(s) to Online_Payment (Paid) after cancelling ${group.rfpNo}`,
  });

  const urlKey = dbConfig.appsScriptUrl.trim();
  let executedAtomically = false;
  let requeueStartRowIndex = (snapshot.onlinePaymentRows[snapshot.onlinePaymentRows.length - 1]?.rowIndex || 1) + 1;
  if ((linkedOpRows.length > 0 || opRequeuePayloads.length > 0) && !legacyMultiWriteUrls.has(urlKey)) {
    try {
      const multiOps: Array<Record<string, unknown>> = [
        {
          op: 'batchUpdate',
          sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
          headerRowIndex: 1,
          updates: rfpCancelUpdates,
          auditMeta: rfpCancelAuditMeta,
        },
      ];
      if (linkedOpRows.length > 0) {
        multiOps.push({
          op: 'batchUpdate',
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          headerRowIndex: 1,
          updates: opUnlockUpdates,
          auditMeta: opUnlockAuditMeta,
        });
      }
      const requeueOpIdx = opRequeuePayloads.length > 0 ? multiOps.length : -1;
      if (opRequeuePayloads.length > 0) {
        multiOps.push({
          op: 'batchAppend',
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          headerRowIndex: 1,
          records: opRequeuePayloads,
          headers: opHeaders,
          createIfMissing: true,
          auditMeta: opRequeueAuditMeta,
        });
      }
      const multiRes = await appsScriptPost<{
        results?: Array<{ startRowIndex?: number }>;
      }>(dbConfig.appsScriptUrl, {
        action: 'opsMultiWrite',
        spreadsheetId,
        auditMeta: rfpCancelAuditMeta,
        operations: multiOps,
      });
      if (requeueOpIdx >= 0 && multiRes.results?.[requeueOpIdx]?.startRowIndex) {
        requeueStartRowIndex = multiRes.results[requeueOpIdx].startRowIndex!;
      }
      executedAtomically = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('Unsupported operational action: opsMultiWrite')) {
        legacyMultiWriteUrls.add(urlKey);
      } else {
        throw err;
      }
    }
  }

  if (!executedAtomically) {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsBatchUpdateRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      headerRowIndex: 1,
      updates: rfpCancelUpdates,
      auditMeta: rfpCancelAuditMeta,
    });

    if (linkedOpRows.length > 0) {
      await appsScriptPost(dbConfig.appsScriptUrl, {
        action: 'opsBatchUpdateRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
        headerRowIndex: 1,
        updates: opUnlockUpdates,
        auditMeta: opUnlockAuditMeta,
      });
    }

    if (opRequeuePayloads.length > 0) {
      const appendRes = await appsScriptPost<{ startRowIndex?: number }>(dbConfig.appsScriptUrl, {
        action: 'opsBatchAppendRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
        headerRowIndex: 1,
        records: opRequeuePayloads,
        headers: opHeaders,
        createIfMissing: true,
        auditMeta: opRequeueAuditMeta,
      });
      if (appendRes.startRowIndex) {
        requeueStartRowIndex = appendRes.startRowIndex;
      }
    }
  }

  if (group.isOnlineLiquidation) {
    clearOnlinePriorStatusesForRfp(group.rfpNo);
  }

  invalidateBillingSnapshotCache();
  return {
    cancelStamp,
    onlineRestores: onlineRestores.map(({ op, restoreStatus }) => ({
      rowIndex: op.rowIndex,
      restoreStatus,
    })),
    createdOnlineRows: opRequeueMemoryBases.map((base, idx) => ({
      ...base,
      rowIndex: requeueStartRowIndex + idx,
    })),
  };
}

/* ======================= OPTIMISTIC RFP / CV / OR SNAPSHOT PATCHERS ======================= */

function applyOnlinePaymentCellPatch(
  row: OnlinePaymentRecord,
  updates: OnlinePaymentOverride,
  effectiveHeaders: string[],
  headerIndex: Map<string, number>
): OnlinePaymentRecord {
  const nextCells = { ...row.cells };
  const setCell = (aliases: string[], displayVal: string) => {
    const matched = findMatchedHeaderName(effectiveHeaders, headerIndex, aliases);
    if (matched) nextCells[matched] = displayVal;
  };
  const nextStatus = updates.status !== undefined ? updates.status.trim() : row.status;
  const nextPaymentDate =
    updates.paymentDate !== undefined
      ? parseSheetDateToIso(updates.paymentDate) || updates.paymentDate.trim()
      : row.paymentDate;
  const nextActualPaid =
    updates.actualAmountPaid !== undefined
      ? parseMoneyString(updates.actualAmountPaid)
      : row.actualAmountPaid;
  const nextTxFee =
    updates.transactionFee !== undefined
      ? parseMoneyString(updates.transactionFee)
      : row.transactionFee;
  const nextTrFee =
    updates.transferFee !== undefined ? parseMoneyString(updates.transferFee) : row.transferFee;
  const nextPaymentRef =
    updates.paymentRef !== undefined ? updates.paymentRef.trim() : row.paymentRef;
  const nextPaidBy = updates.paidBy !== undefined ? updates.paidBy.trim() : row.paidBy;

  if (updates.status !== undefined) setCell(ONLINE_PAYMENT_STATUS_ALIASES, nextStatus);
  if (updates.paymentDate !== undefined) {
    setCell(ONLINE_PAYMENT_PAYMENT_DATE_ALIASES, formatIsoDateForSheet(updates.paymentDate));
  }
  if (updates.actualAmountPaid !== undefined) {
    setCell(ONLINE_PAYMENT_ACTUAL_PAID_ALIASES, nextActualPaid || '');
  }
  if (updates.transactionFee !== undefined) {
    setCell(ONLINE_PAYMENT_TX_FEE_ALIASES, nextTxFee || '');
  }
  if (updates.transferFee !== undefined) {
    setCell(ONLINE_PAYMENT_TR_FEE_ALIASES, nextTrFee || '');
  }
  if (updates.paymentRef !== undefined) setCell(ONLINE_PAYMENT_REF_ALIASES, nextPaymentRef || '');
  if (updates.paidBy !== undefined) setCell(ONLINE_PAYMENT_PAID_BY_ALIASES, nextPaidBy || '');

  return {
    ...row,
    status: nextStatus,
    paymentDate: nextPaymentDate,
    actualAmountPaid: nextActualPaid,
    transactionFee: nextTxFee,
    transferFee: nextTrFee,
    paymentRef: nextPaymentRef,
    paidBy: nextPaidBy,
    cells: nextCells,
  };
}

/**
 * Optimistically patches the cached BillingWorkspaceSnapshot immediately after `createRfpBatch`
 * so the UI updates without a blocking 6-tab `forceRefresh` reload.
 */
export function patchSnapshotAfterCreateRfp(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  payload: CreateRfpPayload,
  artifacts: CreateRfpBatchArtifacts,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot {
  let working = snapshot;
  for (const feeEntry of artifacts.feeSoaEntries) {
    working = patchSnapshotAfterAppendSoa(
      dbConfig,
      working,
      feeEntry.form,
      feeEntry.rowIndex,
      spreadsheetId
    );
  }

  const isOnlineLiq = payload.sourceKind === 'online_liquidation';
  const rfpNoClean = payload.rfpNo.trim();
  const rfpRecords = artifacts.rfpRecords;
  const rfpAll = [...working.rfpAll, ...rfpRecords];
  const cvOrAll =
    artifacts.cvOrRecords.length > 0
      ? [...working.cvOrAll, ...artifacts.cvOrRecords]
      : working.cvOrAll;

  const first = rfpRecords[0];
  const developer = rfpRecords.find((r) => r.developer)?.developer || '';
  const rfpDate = rfpRecords.find((r) => r.rfpDate)?.rfpDate || parseSheetDateToIso(payload.rfpDate) || todayIsoDate();
  const payType = rfpRecords.find((r) => r.payType)?.payType || payload.payType.trim();
  const expectedEbanking = rfpRecords.find((r) => r.expectedEbanking)?.expectedEbanking || '';
  const uniqueBillers = Array.from(new Set(rfpRecords.map((r) => r.biller).filter(Boolean)));
  const billerSummary =
    uniqueBillers.length === 0
      ? '—'
      : uniqueBillers.length === 1
      ? uniqueBillers[0]
      : `${uniqueBillers[0]} +${uniqueBillers.length - 1}`;
  const totalAmount = rfpRecords.reduce((sum, r) => sum + (parseMoneyNumber(r.rfpAmount) ?? 0), 0);
  const newGroup: RfpBatchGroup = {
    groupKey: buildRfpCompositeKey(developer, rfpNoClean),
    rfpNo: rfpNoClean,
    rfpDate,
    developer,
    billerSummary,
    payType,
    isOnlineLiquidation: isOnlineLiq,
    isCancelled: false,
    isMultiAccount: rfpRecords.length > 1,
    accountCount: rfpRecords.length,
    totalAmount,
    cvNumber: '',
    cvDate: '',
    cvReceivedDate: '',
    paymentDate: '',
    expectedEbanking,
    cancelReason: '',
    stage: 'Pending CV',
    rows: rfpRecords,
    orReceipts: artifacts.cvOrRecords,
  };
  const replacedRefs = resolveCancelledRfpRefsForGroup(newGroup, rfpAll);
  if (replacedRefs.length > 0) {
    newGroup.replacedCancelledRfpNos = replacedRefs;
  }

  const rfpGroups = [...working.rfpGroups, newGroup].sort((a, b) => {
    const dateCmp = (b.rfpDate || '').localeCompare(a.rfpDate || '');
    if (dateCmp !== 0) return dateCmp;
    return (b.rows[0]?.rowIndex || 0) - (a.rows[0]?.rowIndex || 0);
  });

  // Update linked Online_Payment rows
  let onlinePaymentRows = working.onlinePaymentRows;
  if (artifacts.opUpdates.length > 0) {
    const effectiveOpHeaders =
      working.onlinePaymentHeaders.length > 0
        ? working.onlinePaymentHeaders
        : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
    const opHeaderIdx = buildHeaderIndex(effectiveOpHeaders);
    const updateByRow = new Map<number, OnlinePaymentOverride>();
    for (const u of artifacts.opUpdates) updateByRow.set(u.rowIndex, u.override);
    onlinePaymentRows = working.onlinePaymentRows.map((row) => {
      const upd = updateByRow.get(row.rowIndex);
      return upd ? applyOnlinePaymentCellPatch(row, upd, effectiveOpHeaders, opHeaderIdx) : row;
    });
  }

  // Tag matched SOAs (plus any consolidated stacked older SOAs whose Online_Payment row was updated) as having an active RFP
  const matchedSoaIds = new Set(
    rfpRecords.map((r) => r.requestId.trim().toLowerCase()).filter(Boolean)
  );
  const updatedOpStatusBySoaId = new Map<string, string>();
  if (isOnlineLiq && artifacts.opUpdates.length > 0) {
    const updatedRowSet = new Set(artifacts.opUpdates.map((u) => u.rowIndex));
    for (const op of onlinePaymentRows) {
      if (!updatedRowSet.has(op.rowIndex)) continue;
      if (op.soaId) {
        const low = op.soaId.trim().toLowerCase();
        matchedSoaIds.add(low);
        updatedOpStatusBySoaId.set(low, op.status || 'RFP Created');
      }
    }
  }
  const matchedCombos = new Set(
    rfpRecords
      .map((r) => buildDuplicateKey(r.accountNo, r.year, r.month, r.transactionType))
      .filter(Boolean)
  );
  const nextLifecycle: SoaLifecycleStatus = 'RFP Processing';
  const soaAll = working.soaAll.map((rec) => {
    if (rec.isCancelled) return rec;
    const idLow = rec.soaId ? rec.soaId.trim().toLowerCase() : '';
    const idMatch = Boolean(idLow && matchedSoaIds.has(idLow));
    const ck = buildDuplicateKey(rec.accountNo, rec.year, rec.month, rec.type);
    const comboMatch = Boolean(ck && matchedCombos.has(ck));
    if (!idMatch && !comboMatch) return rec;
    return {
      ...rec,
      hasRfp: true,
      matchedRfpRef: rfpNoClean,
      lifecycleStatus: nextLifecycle,
      ...(isOnlineLiq
        ? {
            isInOnlinePayment: true,
            onlinePaymentStatus: (idLow && updatedOpStatusBySoaId.get(idLow)) || 'RFP Created',
          }
        : {}),
    };
  });
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const duplicateIndex = new Map<string, DuplicateMatch[]>();
  working.duplicateIndex.forEach((list, k) => duplicateIndex.set(k, [...list]));
  for (const r of rfpRecords) {
    const key = buildDuplicateKey(r.accountNo, r.year, r.month, r.transactionType);
    if (key) {
      addDuplicateToIndex(duplicateIndex, key, {
        source: 'RFP_Request',
        referenceId: rfpNoClean,
        rowIndex: r.rowIndex,
        accountNo: extractBaseAccountNo(r.accountNo),
        year: r.year,
        month: r.month,
        type: r.transactionType,
      });
    }
  }

  const next: BillingWorkspaceSnapshot = {
    ...working,
    soaAll,
    soaWithoutRfp,
    rfpAll,
    rfpGroups,
    cvOrAll,
    onlinePaymentRows,
    duplicateIndex,
    rfpCount: working.rfpCount + (first ? rfpRecords.length : 0),
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

/**
 * Optimistically patches the cached BillingWorkspaceSnapshot immediately after
 * `releaseCvAndCheque` or `releaseOnlineLiquidationCv`.
 */
export function patchSnapshotAfterCvRelease(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  group: RfpBatchGroup,
  params: {
    cvNumber: string;
    cvDate: string;
    dateReceived: string;
    isOnlineLiquidation: boolean;
  },
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot {
  const trimmedCv = params.cvNumber.trim();
  const cvDateIso = parseSheetDateToIso(params.cvDate) || params.cvDate.trim() || todayIsoDate();
  const dateReceivedIso =
    parseSheetDateToIso(params.dateReceived) || params.dateReceived.trim() || cvDateIso;
  const nextStatus = params.isOnlineLiquidation ? 'Paid & Liquidated' : 'Cheque Released';
  const nextStage: RfpStage = params.isOnlineLiquidation ? 'Paid & Liquidated' : 'Cheque Released';
  const nextLifecycle: SoaLifecycleStatus = params.isOnlineLiquidation
    ? 'Paid & Liquidated'
    : 'Cheque Released';

  const targetRowIndices = new Set(group.rows.map((r) => r.rowIndex));
  const targetReqIds = new Set(
    group.rows.map((r) => r.requestId.trim().toLowerCase()).filter(Boolean)
  );
  const targetCombos = new Set(
    group.rows
      .map((r) => buildDuplicateKey(r.accountNo, r.year, r.month, r.transactionType))
      .filter(Boolean)
  );

  const patchRfpRow = (r: RfpRecord): RfpRecord =>
    targetRowIndices.has(r.rowIndex)
      ? {
          ...r,
          cvNumber: trimmedCv,
          cvDate: cvDateIso,
          cvReceivedDate: dateReceivedIso,
          rfpStatus: nextStatus,
          ...(params.isOnlineLiquidation ? { paymentDate: dateReceivedIso } : {}),
        }
      : r;

  const rfpAll = snapshot.rfpAll.map(patchRfpRow);
  const rfpGroups = snapshot.rfpGroups.map((g) =>
    g.groupKey === group.groupKey
      ? {
          ...g,
          cvNumber: trimmedCv,
          cvDate: cvDateIso,
          cvReceivedDate: dateReceivedIso,
          ...(params.isOnlineLiquidation ? { paymentDate: dateReceivedIso } : {}),
          stage: nextStage,
          rows: g.rows.map(patchRfpRow),
        }
      : g
  );

  let onlinePaymentRows = snapshot.onlinePaymentRows;
  const siblingSoaStatusById = new Map<string, string>();
  if (params.isOnlineLiquidation && targetReqIds.size > 0) {
    const effectiveOpHeaders =
      snapshot.onlinePaymentHeaders.length > 0
        ? snapshot.onlinePaymentHeaders
        : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
    const opHeaderIdx = buildHeaderIndex(effectiveOpHeaders);
    const siblingTargetByRow = new Map<number, string>();
    for (const op of snapshot.onlinePaymentRows) {
      if (isMovedToChequeStatus(op.status)) continue;
      if (!op.soaId || !targetReqIds.has(op.soaId.trim().toLowerCase())) continue;
      const parentLabel = `${normalizeMonthName(op.month)} ${normalizeYearValue(op.year)}`.trim();
      const sibs = findConsolidatedSiblingOnlineRows(
        op,
        snapshot.onlinePaymentRows,
        snapshot.accountEquivalenceMap
      );
      for (const sib of sibs) {
        const sibSt = parentLabel
          ? `Paid & Liquidated (Consolidated into ${parentLabel})`
          : 'Paid & Liquidated (Consolidated)';
        siblingTargetByRow.set(sib.rowIndex, sibSt);
        if (sib.soaId) siblingSoaStatusById.set(sib.soaId.trim().toLowerCase(), sibSt);
      }
    }
    onlinePaymentRows = snapshot.onlinePaymentRows.map((op) => {
      if (isMovedToChequeStatus(op.status)) return op;
      if (op.soaId && targetReqIds.has(op.soaId.trim().toLowerCase())) {
        return applyOnlinePaymentCellPatch(
          op,
          { status: 'Paid & Liquidated' },
          effectiveOpHeaders,
          opHeaderIdx
        );
      }
      const sibSt = siblingTargetByRow.get(op.rowIndex);
      if (sibSt) {
        return applyOnlinePaymentCellPatch(
          op,
          { status: sibSt },
          effectiveOpHeaders,
          opHeaderIdx
        );
      }
      return op;
    });
  }

  const soaAll = snapshot.soaAll.map((rec) => {
    if (rec.isCancelled) return rec;
    const idLow = rec.soaId ? rec.soaId.trim().toLowerCase() : '';
    const idMatch = Boolean(idLow && (targetReqIds.has(idLow) || siblingSoaStatusById.has(idLow)));
    const ck = buildDuplicateKey(rec.accountNo, rec.year, rec.month, rec.type);
    const comboMatch =
      Boolean(ck && targetCombos.has(ck)) &&
      (rec.matchedRfpRef || '').trim().toLowerCase() === group.rfpNo.trim().toLowerCase();
    if (!idMatch && !comboMatch) return rec;
    return {
      ...rec,
      hasRfp: true,
      matchedRfpRef: rec.matchedRfpRef || group.rfpNo,
      matchedCvNo: trimmedCv,
      lifecycleStatus: nextLifecycle,
      ...(params.isOnlineLiquidation
        ? {
            onlinePaymentStatus:
              (idLow && siblingSoaStatusById.get(idLow)) || 'Paid & Liquidated',
          }
        : {}),
    };
  });
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    rfpHeaders: ensureDateReceivedHeader(snapshot.rfpHeaders),
    soaAll,
    soaWithoutRfp,
    rfpAll,
    rfpGroups,
    onlinePaymentRows,
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

/**
 * Optimistically patches the cached BillingWorkspaceSnapshot immediately after `encodeCvOrReceipts`.
 */
export function patchSnapshotAfterEncodeOr(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  group: RfpBatchGroup,
  createdCvOrRecords: CvOrRecord[],
  latestReceiptDate: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): BillingWorkspaceSnapshot {
  const payDateIso = parseSheetDateToIso(latestReceiptDate) || latestReceiptDate || todayIsoDate();
  const targetRowIndices = new Set(group.rows.map((r) => r.rowIndex));
  const targetReqIds = new Set(
    group.rows.map((r) => r.requestId.trim().toLowerCase()).filter(Boolean)
  );
  const targetCombos = new Set(
    group.rows
      .map((r) => buildDuplicateKey(r.accountNo, r.year, r.month, r.transactionType))
      .filter(Boolean)
  );

  const patchRfpRow = (r: RfpRecord): RfpRecord =>
    targetRowIndices.has(r.rowIndex)
      ? {
          ...r,
          paymentDate: payDateIso,
          rfpStatus: 'Paid',
        }
      : r;

  const rfpAll = snapshot.rfpAll.map(patchRfpRow);
  const cvOrAll = [...snapshot.cvOrAll, ...createdCvOrRecords];
  const rfpGroups = snapshot.rfpGroups.map((g) =>
    g.groupKey === group.groupKey
      ? {
          ...g,
          paymentDate: payDateIso,
          stage: 'Paid' as RfpStage,
          rows: g.rows.map(patchRfpRow),
          orReceipts: [...g.orReceipts, ...createdCvOrRecords],
        }
      : g
  );

  const soaAll = snapshot.soaAll.map((rec) => {
    if (rec.isCancelled) return rec;
    const idMatch = rec.soaId && targetReqIds.has(rec.soaId.trim().toLowerCase());
    const ck = buildDuplicateKey(rec.accountNo, rec.year, rec.month, rec.type);
    const comboMatch =
      Boolean(ck && targetCombos.has(ck)) &&
      (rec.matchedRfpRef || '').trim().toLowerCase() === group.rfpNo.trim().toLowerCase();
    if (!idMatch && !comboMatch) return rec;
    return {
      ...rec,
      lifecycleStatus: 'Paid' as SoaLifecycleStatus,
    };
  });
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    soaAll,
    soaWithoutRfp,
    rfpAll,
    rfpGroups,
    cvOrAll,
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

/**
 * Optimistically patches the cached BillingWorkspaceSnapshot immediately after `cancelRfpBatch`.
 */
export function patchSnapshotAfterCancelRfp(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  group: RfpBatchGroup,
  cancelStamp: string,
  onlineRestores: Array<{ rowIndex: number; restoreStatus: string }>,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  createdOnlineRows: OnlinePaymentRecord[] = []
): BillingWorkspaceSnapshot {
  const targetRowIndices = new Set(group.rows.map((r) => r.rowIndex));
  const targetReqIds = new Set(
    group.rows.map((r) => r.requestId.trim().toLowerCase()).filter(Boolean)
  );
  const targetCombos = new Set(
    group.rows
      .map((r) => buildDuplicateKey(r.accountNo, r.year, r.month, r.transactionType))
      .filter(Boolean)
  );

  const patchRfpRow = (r: RfpRecord): RfpRecord =>
    targetRowIndices.has(r.rowIndex)
      ? {
          ...r,
          rfpCancel: cancelStamp,
          rfpStatus: 'Cancelled',
          isCancelled: true,
        }
      : r;

  const rfpAll = snapshot.rfpAll.map(patchRfpRow);
  const nextCancelledGroupKey = group.groupKey.endsWith('::cancelled')
    ? group.groupKey
    : `${group.groupKey}::cancelled`;
  const rfpGroups = snapshot.rfpGroups.map((g) => {
    if (g.groupKey === group.groupKey) {
      return {
        ...g,
        groupKey: nextCancelledGroupKey,
        isCancelled: true,
        cancelReason: cancelStamp,
        stage: 'Cancelled' as RfpStage,
        rows: g.rows.map(patchRfpRow),
      };
    }
    if (!g.isCancelled) {
      const refs = resolveCancelledRfpRefsForGroup(
        g,
        rfpAll,
        snapshot.migratedAll,
        snapshot.accountEquivalenceMap
      );
      return refs.length > 0 ? { ...g, replacedCancelledRfpNos: refs } : g;
    }
    return g;
  });
  const cancelledCompKeyLow = group.rfpNo
    ? buildRfpCompositeKey(group.developer, group.rfpNo).toLowerCase()
    : '';
  const migratedCancelledRfpGroups = (snapshot.migratedCancelledRfpGroups || []).filter(
    (mg) =>
      !cancelledCompKeyLow ||
      buildRfpCompositeKey(mg.developer, mg.rfpNo).toLowerCase() !== cancelledCompKeyLow
  );

  // Restore Online_Payment rows and append any re-queued migrated Online/PRF rows
  let onlinePaymentRows = snapshot.onlinePaymentRows;
  if (onlineRestores.length > 0) {
    const effectiveOpHeaders =
      snapshot.onlinePaymentHeaders.length > 0
        ? snapshot.onlinePaymentHeaders
        : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
    const opHeaderIdx = buildHeaderIndex(effectiveOpHeaders);
    const restoreMap = new Map<number, string>();
    for (const r of onlineRestores) restoreMap.set(r.rowIndex, r.restoreStatus);
    onlinePaymentRows = snapshot.onlinePaymentRows.map((op) => {
      const st = restoreMap.get(op.rowIndex);
      return st ? applyOnlinePaymentCellPatch(op, { status: st }, effectiveOpHeaders, opHeaderIdx) : op;
    });
  }
  if (createdOnlineRows.length > 0) {
    onlinePaymentRows = [...onlinePaymentRows, ...createdOnlineRows];
  }

  // Index remaining active RFPs and updated Online_Payment rows to accurately restore SOA lifecycle
  const remainingActiveRfpBySoaId = new Map<string, RfpRecord>();
  for (const r of rfpAll) {
    if (r.isCancelled) continue;
    const idLow = r.requestId.trim().toLowerCase();
    if (idLow && !remainingActiveRfpBySoaId.has(idLow)) {
      remainingActiveRfpBySoaId.set(idLow, r);
    }
  }
  const activeOpBySoaId = new Map<string, OnlinePaymentRecord>();
  for (const op of onlinePaymentRows) {
    if (isMovedToChequeStatus(op.status)) continue;
    const idLow = op.soaId.trim().toLowerCase();
    if (idLow) activeOpBySoaId.set(idLow, op);
  }

  const restoredSoaIds = new Set<string>();
  if (onlineRestores.length > 0) {
    const restoredRowSet = new Set(onlineRestores.map((r) => r.rowIndex));
    for (const op of onlinePaymentRows) {
      if (restoredRowSet.has(op.rowIndex) && op.soaId) {
        restoredSoaIds.add(op.soaId.trim().toLowerCase());
      }
    }
  }
  for (const op of createdOnlineRows) {
    if (op.soaId) restoredSoaIds.add(op.soaId.trim().toLowerCase());
  }

  const soaAll = snapshot.soaAll.map((rec) => {
    if (rec.isCancelled) return rec;
    const idLow = rec.soaId.trim().toLowerCase();
    const ck = buildDuplicateKey(rec.accountNo, rec.year, rec.month, rec.type);
    const wasInCancelled =
      (idLow && (targetReqIds.has(idLow) || restoredSoaIds.has(idLow))) ||
      (Boolean(ck && targetCombos.has(ck)) &&
        (rec.matchedRfpRef || '').trim().toLowerCase() === group.rfpNo.trim().toLowerCase());
    if (!wasInCancelled) return rec;

    const otherActive = idLow ? remainingActiveRfpBySoaId.get(idLow) : undefined;
    if (otherActive) {
      return {
        ...rec,
        hasRfp: true,
        matchedRfpRef: otherActive.rfpNo,
        matchedCvNo: otherActive.cvNumber,
      };
    }

    const opMatch = idLow ? activeOpBySoaId.get(idLow) : undefined;
    if (opMatch) {
      return {
        ...rec,
        hasRfp: false,
        matchedRfpRef: '',
        matchedCvNo: '',
        isInOnlinePayment: true,
        onlinePaymentStatus: opMatch.status,
        lifecycleStatus: isOnlinePaymentRecordPaidOrConsolidated(opMatch)
          ? ('Paid Online (For Liquidation)' as SoaLifecycleStatus)
          : ('Queued Online' as SoaLifecycleStatus),
      };
    }

    const treatmentInfo = classifySoaBillingTreatment({
      type: rec.type,
      arrear: rec.arrear,
      currentDue: rec.currentDue,
      totalDue: rec.totalDue,
      isCancelled: rec.isCancelled,
    });
    return {
      ...rec,
      hasRfp: false,
      matchedRfpRef: '',
      matchedCvNo: '',
      lifecycleStatus: resolveUnlinkedSoaLifecycleStatus(rec.isCancelled, treatmentInfo),
    };
  });
  const soaWithoutRfp = soaAll.filter((r) => !r.hasRfp).sort(sortByPayeeThenDeveloper);

  const duplicateIndex = new Map<string, DuplicateMatch[]>();
  snapshot.duplicateIndex.forEach((list, k) => {
    const filtered = list.filter(
      (m) => !(m.source === 'RFP_Request' && targetRowIndices.has(m.rowIndex))
    );
    if (filtered.length > 0) duplicateIndex.set(k, filtered);
  });

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    soaAll,
    soaWithoutRfp,
    rfpAll,
    rfpGroups,
    migratedCancelledRfpGroups,
    onlinePaymentRows,
    duplicateIndex,
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
}

const TRANSFERRED_TO_RFP_REGEX = /\[Transferred to:\s*([^\]]+)\]/i;

/**
 * Extracts replacement RFP number(s) recorded inside a cancelled RFP's `RFP Cancel` stamp
 * (e.g. `Cancelled (2026-04-15 by admin) [Transferred to: 2026-04-0001299, 2026-04-0001300]: ...`).
 */
export function parseTransferredToRfpNos(rfpCancel: string | undefined): string[] {
  if (!rfpCancel) return [];
  const match = TRANSFERRED_TO_RFP_REGEX.exec(rfpCancel);
  if (!match || !match[1]) return [];
  return match[1]
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Resolves all prior Cancelled RFP number(s) replaced by an active RFP (or draft RFP preview).
 * Works across BOTH live `RFP_Request` AND legacy `Migrated_Bills_2026` cancelled RFPs for:
 *  1. Direct "Cancel & Transfer to New RFP" links stamped via `[Transferred to: ...]`
 *  2. Any SOA / Account+Year+Month+Type (including alt-CAN account aliases) re-processed after cancellation
 * Excludes partial single-line removals (`{rfpNo}-REMOVED`) and self-references.
 */
export function resolveCancelledRfpRefsForGroup(
  group: Pick<RfpBatchGroup, 'rfpNo' | 'isCancelled' | 'rows'>,
  rfpAll: RfpRecord[],
  migratedAll?: MigratedBillRecord[],
  accountEquivalenceMap?: Map<string, Set<string>>
): string[] {
  if (group.isCancelled) return [];
  if ((!rfpAll || rfpAll.length === 0) && (!migratedAll || migratedAll.length === 0)) return [];
  const currentRfpLower = (group.rfpNo || '').trim().toLowerCase();

  const targetSoaIds = new Set<string>();
  const targetDupKeys = new Set<string>();
  const targetAccPeriodKeys = new Set<string>();
  for (const r of group.rows || []) {
    if (r.requestId?.trim()) targetSoaIds.add(r.requestId.trim().toLowerCase());
    const txType = r.transactionType || 'Bills';
    const dk = buildDuplicateKey(r.accountNo, r.year, r.month, txType);
    if (dk) targetDupKeys.add(dk);
    const normAcc = normalizeAccountKey(r.accountNo);
    const yr = normalizeYearValue(r.year);
    const mo = normalizeMonthName(r.month).toLowerCase();
    const equivSet =
      normAcc && accountEquivalenceMap?.get(normAcc)
        ? accountEquivalenceMap.get(normAcc)!
        : normAcc
        ? new Set([normAcc])
        : null;
    if (equivSet && yr && mo) {
      for (const eqAcc of equivSet) {
        const eqDk = buildDuplicateKey(eqAcc, yr, mo, txType);
        if (eqDk) targetDupKeys.add(eqDk);
        targetAccPeriodKeys.add(`${eqAcc}|${yr}|${mo}`);
      }
    }
  }

  const found = new Map<string, { rfpNo: string; sortKey: number }>();

  for (const rec of rfpAll || []) {
    if (!rec.isCancelled) continue;
    const recRfpNo = (rec.rfpNo || '').trim();
    if (!recRfpNo) continue;
    const recRfpLower = recRfpNo.toLowerCase();
    if (recRfpLower.endsWith('-removed')) continue;
    if (currentRfpLower && recRfpLower === currentRfpLower) continue;

    let matched = false;

    if (currentRfpLower && rec.rfpCancel) {
      const transferredNos = parseTransferredToRfpNos(rec.rfpCancel);
      if (transferredNos.some((n) => n.toLowerCase() === currentRfpLower)) {
        matched = true;
      }
    }

    if (!matched && rec.requestId?.trim() && targetSoaIds.has(rec.requestId.trim().toLowerCase())) {
      matched = true;
    }

    if (!matched) {
      const recDk = buildDuplicateKey(
        rec.accountNo,
        rec.year,
        rec.month,
        rec.transactionType || 'Bills'
      );
      if (recDk && targetDupKeys.has(recDk)) {
        matched = true;
      }
    }

    if (matched && !found.has(recRfpLower)) {
      found.set(recRfpLower, { rfpNo: recRfpNo, sortKey: rec.rowIndex || 0 });
    }
  }

  // Also check legacy 2026 cancelled RFPs in Migrated_Bills_2026
  for (const m of migratedAll || []) {
    if (!m.isCancelled || !hasRealRfpNo(m.rfpNo)) continue;
    const recRfpNo = (m.rfpNo || '').trim();
    const recRfpLower = recRfpNo.toLowerCase();
    if (recRfpLower.endsWith('-removed')) continue;
    if (currentRfpLower && recRfpLower === currentRfpLower) continue;

    let matched = false;
    if (m.referenceId?.trim() && targetSoaIds.has(m.referenceId.trim().toLowerCase())) {
      matched = true;
    }
    if (!matched) {
      const migDk = buildDuplicateKey(m.accountNo, m.year, m.month, m.type || 'Bills');
      if (migDk && targetDupKeys.has(migDk)) {
        matched = true;
      }
    }
    if (!matched && !isNonBillConnectedSoaType(m.type)) {
      const normAcc = normalizeAccountKey(m.accountNo);
      const yr = normalizeYearValue(m.year);
      const mo = normalizeMonthName(m.month).toLowerCase();
      if (normAcc && yr && mo && targetAccPeriodKeys.has(`${normAcc}|${yr}|${mo}`)) {
        matched = true;
      }
    }

    if (matched && !found.has(recRfpLower)) {
      found.set(recRfpLower, { rfpNo: recRfpNo, sortKey: -1000000 + (m.rowIndex || 0) });
    }
  }

  return Array.from(found.values())
    .sort((a, b) => a.sortKey - b.sortKey)
    .map((x) => x.rfpNo);
}

/**
 * Cancels an existing RFP following all standard cancellation rules (archiving the full-detail
 * copy in Cancelled RFPs and restoring any untransferred SOAs / Online_Payment rows) AND
 * atomically creates 1 or more replacement RFPs (supporting move-all, move-some, split across
 * multiple RFPs, and inline edits before transfer).
 */
export async function cancelAndTransferRfpBatch(
  dbConfig: DatabaseConfig,
  sourceGroup: RfpBatchGroup,
  targets: TransferRfpTargetInput[],
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  cancelReason = '',
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<{ createdRfpNos: string[]; createdRowCount: number; returnedSoaCount: number }> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Transferring an RFP requires Apps Script Bridge mode.');
  }
  const activeTargets = targets.filter((t) => t.lines.length > 0);
  if (activeTargets.length === 0) {
    throw new Error('Assign at least one line to a new RFP before transferring.');
  }

  // Validate target RFP numbers (non-empty, unique across targets, not colliding with active RFPs of the SAME developer or source RFP)
  const sourceDevNorm = (sourceGroup.developer || '').trim().toLowerCase();
  const activeRfpNoSet = new Set(
    (snapshot.rfpGroups || [])
      .filter(
        (g) =>
          !g.isCancelled &&
          (!sourceDevNorm || (g.developer || '').trim().toLowerCase() === sourceDevNorm)
      )
      .map((g) => g.rfpNo.trim().toLowerCase())
  );
  const seenTargets = new Set<string>();
  for (const t of activeTargets) {
    const cleanNo = t.rfpNo.trim();
    if (!cleanNo) {
      throw new Error('Every replacement RFP must have an official RFP number.');
    }
    const low = cleanNo.toLowerCase();
    if (low === sourceGroup.rfpNo.trim().toLowerCase()) {
      throw new Error(`Replacement RFP number ${cleanNo} cannot be the same as the cancelled RFP.`);
    }
    if (seenTargets.has(low)) {
      throw new Error(`Duplicate replacement RFP number detected: ${cleanNo}.`);
    }
    if (activeRfpNoSet.has(low)) {
      throw new Error(
        `RFP number ${cleanNo} already exists as an active RFP for ${sourceGroup.developer || 'this developer'}.`
      );
    }
    seenTargets.add(low);
  }

  const rfpHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const opHeaders =
    snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const cvOrHeaders =
    snapshot.cvOrHeaders && snapshot.cvOrHeaders.length > 0
      ? snapshot.cvOrHeaders
      : Array.from(DEFAULT_CV_OR_HEADERS);

  const createdRfpNos = activeTargets.map((t) => t.rfpNo.trim());
  const trimmedReason = cancelReason.trim();
  const transferTag = `[Transferred to: ${createdRfpNos.join(', ')}]`;
  const cancelStamp = `Cancelled (${todayIsoDate()} by ${actorUsername}) ${transferTag}${
    trimmedReason ? `: ${trimmedReason}` : ''
  }`;

  // 1. Cancel original RFP rows (identical to cancelRfpBatch rules)
  const cancelPatch = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
    { aliases: ['RFP Cancel', 'Cancel'], value: cancelStamp },
    { aliases: ['RFP Status', 'Status'], value: 'Cancelled' },
  ]);
  const rfpCancelUpdates = sourceGroup.rows.map((r) => ({
    rowIndex: r.rowIndex,
    record: cancelPatch,
    recordKey: `${sourceGroup.rfpNo} / ${r.accountNo}`,
    expectedKeyColumn: r.rfpNo ? 'RFP No' : '',
    expectedKeyValue: r.rfpNo || '',
    summary: `Cancelled RFP ${sourceGroup.rfpNo} (${r.accountNo}) ${transferTag}${
      trimmedReason ? ` — ${trimmedReason}` : ''
    }`,
  }));

  // 2. Build replacement RFP_Request rows across all targets
  const isOnlineLiq = sourceGroup.isOnlineLiquidation;
  const initialStatus = isOnlineLiq ? 'For Liquidation (CV Pending)' : 'RFP Processing';
  const rfpCategory = isOnlineLiq ? 'Online Liquidation' : 'Regular';

  const newRfpRecords: Array<Record<string, string | number>> = [];
  for (const target of activeTargets) {
    const cleanTargetNo = target.rfpNo.trim();
    const rfpDateSheet = formatIsoDateForSheet(target.rfpDate) || todaySheetDate();
    const effectivePayType =
      target.payType.trim() || sourceGroup.payType || (isOnlineLiq ? 'E-Banking' : 'Cheque');

    for (const line of target.lines) {
      const yearNum = Number(normalizeYearValue(line.year));
      newRfpRecords.push(
        mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
          { aliases: ['Request ID', 'SOA ID', 'SOA_ID'], value: line.soaId.trim() },
          { aliases: ['Account_No', 'Account No', 'AccountNo'], value: line.accountNo.trim() },
          {
            aliases: ['Year', 'Billing Year'],
            value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : line.year.trim(),
          },
          { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(line.month) },
          { aliases: ['Transaction Type'], value: line.transactionType.trim() || 'Bills' },
          { aliases: ['Account Status'], value: 'Active' },
          { aliases: ['Biller', 'Payee'], value: line.biller.trim() },
          { aliases: ['Site', 'Site Code'], value: line.site.trim() },
          { aliases: ['Developer', 'Company'], value: line.developer.trim() },
          { aliases: ['Type'], value: rfpCategory },
          {
            aliases: ['Submitted', 'Date Submitted'],
            value: formatIsoDateForSheet(line.submitted),
          },
          { aliases: ['Link', 'Drive Folder Link'], value: line.link.trim() },
          { aliases: ['Date From', 'From'], value: formatIsoDateForSheet(line.dateFrom) },
          { aliases: ['Date To', 'To'], value: formatIsoDateForSheet(line.dateTo) },
          { aliases: ['Due Date'], value: formatIsoDateForSheet(line.dueDate) },
          { aliases: ['Consumption'], value: line.consumption.trim() },
          { aliases: ['Pay Type', 'Payment Type'], value: effectivePayType },
          { aliases: ['RFP No', 'RFP ID'], value: cleanTargetNo },
          { aliases: ['RFP Date'], value: rfpDateSheet },
          { aliases: ['RFP Amount', 'Amount'], value: formatOptionalNumericForSheet(line.amount) },
          { aliases: ['RFP Cancel'], value: '' },
          { aliases: ['RFP Status', 'Status'], value: initialStatus },
        ])
      );
    }
  }

  // 3. Reconcile Online_Payment statuses (restore untransferred lines; tag any newly added lines)
  const transferredSoaIdSet = new Set<string>();
  const transferredOpRowSet = new Set<number>();
  for (const target of activeTargets) {
    for (const line of target.lines) {
      if (line.soaId.trim()) transferredSoaIdSet.add(line.soaId.trim().toLowerCase());
      if (line.onlinePaymentRowIndex) transferredOpRowSet.add(line.onlinePaymentRowIndex);
    }
  }

  const cancelImpact = previewCancelRfpImpact(sourceGroup, snapshot);
  const opUpdates: Array<{
    rowIndex: number;
    record: Record<string, string | number>;
    recordKey: string;
    expectedKeyColumn: string;
    expectedKeyValue: string;
    summary: string;
  }> = [];
  const handledOpRowIndices = new Set<number>();

  // Restore untransferred online rows to their prior status (old cancel rule)
  for (const item of cancelImpact.onlineRestores) {
    const soaKey = (item.op.soaId || '').trim().toLowerCase();
    const isTransferred =
      handledOpRowIndices.has(item.op.rowIndex) ||
      transferredOpRowSet.has(item.op.rowIndex) ||
      (soaKey && transferredSoaIdSet.has(soaKey));
    if (isTransferred) {
      handledOpRowIndices.add(item.op.rowIndex);
      continue;
    }
    handledOpRowIndices.add(item.op.rowIndex);
    opUpdates.push({
      rowIndex: item.op.rowIndex,
      record: buildOnlinePaymentPatchRecord({ status: item.restoreStatus }, opHeaders),
      recordKey: item.op.soaId || item.op.accountNo,
      expectedKeyColumn: item.op.soaId ? 'SOA ID' : '',
      expectedKeyValue: item.op.soaId || '',
      summary: `Returned untransferred Online_Payment ${item.op.soaId || item.op.accountNo} to ${item.restoreStatus} after cancelling ${sourceGroup.rfpNo}`,
    });
  }

  // Re-queue any untransferred migrated Online/PRF lines that had no Online_Payment row
  const opRequeuePayloads: Array<Record<string, string | number>> = [];
  for (const item of cancelImpact.onlineRequeues) {
    const r = item.rfpRow;
    const reqIdLow = (r.requestId || '').trim().toLowerCase();
    const isTransferred = reqIdLow
      ? transferredSoaIdSet.has(reqIdLow)
      : activeTargets.some((t) =>
          t.lines.some(
            (l) =>
              buildDuplicateKey(l.accountNo, l.year, l.month, l.transactionType || 'Bills') ===
              buildDuplicateKey(r.accountNo, r.year, r.month, r.transactionType || 'Bills')
          )
        );
    if (isTransferred) continue;
    const baseSoa: SoaRecord = item.soa || {
      rowIndex: 0,
      soaId: r.requestId || '',
      type: r.transactionType || 'Bills',
      year: r.year,
      month: r.month,
      accountNo: r.accountNo,
      payee: r.biller,
      site: r.site,
      developer: r.developer,
      dateSubmitted: r.submitted,
      dateCreated: '',
      from: r.dateFrom,
      to: r.dateTo,
      dueDate: r.dueDate,
      gracePeriod: '',
      consumption: r.consumption,
      arrear: '',
      currentDue: '',
      amountBeforeDue: '',
      totalDue: r.rfpAmount,
      link: r.link,
      recommendedPayType: r.payType || 'PRF',
      hasRfp: false,
      matchedRfpRef: null,
      matchedCvNo: null,
      isInOnlinePayment: false,
      onlinePaymentStatus: '',
      isCancelled: false,
      billingTreatment: 'standard',
      requiresDisbursement: true,
      advanceDepositAmount: 0,
      advanceApplied: 0,
      creditRemaining: 0,
      lifecycleStatus: 'Paid Online (For Liquidation)',
    };
    const basePayload = buildOnlinePaymentRecordPayload(baseSoa, opHeaders, actorUsername, {
      status: item.restoreStatus,
      payType: r.payType || sourceGroup.payType || 'PRF',
      totalDue: r.rfpAmount || baseSoa.totalDue,
    });
    const extraPatch = buildOnlinePaymentPatchRecord(
      {
        status: item.restoreStatus,
        paymentDate: item.paymentDate || undefined,
        actualAmountPaid: r.rfpAmount || baseSoa.totalDue || undefined,
      },
      opHeaders
    );
    opRequeuePayloads.push({ ...basePayload, ...extraPatch });
  }

  // Tag any newly added online rows (not originally in sourceGroup) as RFP Created
  if (isOnlineLiq) {
    const opTagPatch = buildOnlinePaymentPatchRecord({ status: 'RFP Created' }, opHeaders);
    for (const target of activeTargets) {
      for (const line of target.lines) {
        const matchedOp = line.onlinePaymentRowIndex
          ? snapshot.onlinePaymentRows.find((r) => r.rowIndex === line.onlinePaymentRowIndex)
          : line.soaId.trim()
          ? snapshot.onlinePaymentRows.find(
              (r) =>
                !isMovedToChequeStatus(r.status) &&
                r.soaId.trim().toLowerCase() === line.soaId.trim().toLowerCase()
            )
          : undefined;
        if (!matchedOp || handledOpRowIndices.has(matchedOp.rowIndex)) continue;
        const stLow = (matchedOp.status || '').toLowerCase();
        if (stLow.includes('rfp created') || stLow.includes('liquidat')) continue;
        handledOpRowIndices.add(matchedOp.rowIndex);
        opUpdates.push({
          rowIndex: matchedOp.rowIndex,
          record: opTagPatch,
          recordKey: matchedOp.soaId || matchedOp.accountNo,
          expectedKeyColumn: matchedOp.soaId ? 'SOA ID' : '',
          expectedKeyValue: matchedOp.soaId || '',
          summary: `Tagged Online_Payment ${matchedOp.soaId || matchedOp.accountNo} as RFP Created (${target.rfpNo.trim()})`,
        });
      }
    }
  }

  // 4. Carry over existing Online Liquidation CV_OR receipt entries to their target new RFP(s)
  const cvOrCarryOverRecords: Array<Record<string, string | number>> = [];
  if (isOnlineLiq && sourceGroup.orReceipts.length > 0) {
    for (const target of activeTargets) {
      const targetNormAccts = new Set(
        target.lines.map((l) => normalizeAccountKey(l.accountNo)).filter(Boolean)
      );
      const matchingReceipts = sourceGroup.orReceipts.filter((rec) => {
        const recAcct = normalizeAccountKey(rec.accountNo);
        if (recAcct) return targetNormAccts.has(recAcct);
        return activeTargets.length === 1;
      });
      for (const rec of matchingReceipts) {
        cvOrCarryOverRecords.push(
          mapCanonicalFieldsToLiveHeaders(cvOrHeaders, [
            { aliases: ['Developer', 'Company'], value: target.lines[0]?.developer || sourceGroup.developer || rec.developer },
            { aliases: ['RFP No', 'RFP_No', 'RFP ID'], value: target.rfpNo.trim() },
            { aliases: ['CV No', 'CV Number', 'CV_No'], value: '' },
            { aliases: ['CV Date'], value: '' },
            { aliases: ['Receipt Type', 'OR Type', 'Receipt'], value: rec.receiptType },
            {
              aliases: ['Receipt Date', 'OR Date', 'Payment Date'],
              value: formatIsoDateForSheet(rec.receiptDate) || rec.receiptDate,
            },
            { aliases: ['Account No', 'Account_No', 'AccountNo'], value: rec.accountNo },
            { aliases: ['Receipt No', 'OR Number', 'Reference No'], value: rec.receiptNo },
            { aliases: ['Amount', 'Receipt Amount'], value: formatOptionalNumericForSheet(rec.amount) },
          ])
        );
      }
    }
  }

  // Count how many original rows were NOT transferred (returning to Without RFP)
  const returnedSoaCount = sourceGroup.rows.filter((origRow) => {
    if (origRow.requestId?.trim()) {
      return !transferredSoaIdSet.has(origRow.requestId.trim().toLowerCase());
    }
    const origDk = buildDuplicateKey(
      origRow.accountNo,
      origRow.year,
      origRow.month,
      origRow.transactionType || 'Bills'
    );
    return !activeTargets.some((t) =>
      t.lines.some(
        (l) =>
          buildDuplicateKey(l.accountNo, l.year, l.month, l.transactionType || 'Bills') === origDk
      )
    );
  }).length;

  const cancelAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement (Cancel & Transfer)',
    actionType: 'CANCEL',
    recordKey: sourceGroup.rfpNo,
    summary: `Cancelled RFP ${sourceGroup.rfpNo} and transferred to ${createdRfpNos.join(', ')}${
      returnedSoaCount > 0 ? ` (${returnedSoaCount} SOA(s) returned to Without RFP)` : ''
    }${trimmedReason ? ` — ${trimmedReason}` : ''}`,
  });

  const createAuditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement (Cancel & Transfer)',
    actionType: 'CREATE',
    recordKey: createdRfpNos.join(', '),
    summary: `Created ${createdRfpNos.length} replacement RFP(s) [${createdRfpNos.join(', ')}] (${newRfpRecords.length} row(s)) from Cancelled RFP ${sourceGroup.rfpNo}`,
  });

  const urlKey = dbConfig.appsScriptUrl.trim();
  let executedAtomically = false;

  if (!legacyMultiWriteUrls.has(urlKey)) {
    try {
      const multiOps: Array<Record<string, unknown>> = [
        {
          op: 'batchUpdate',
          sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
          updates: rfpCancelUpdates,
          auditMeta: cancelAuditMeta,
        },
        {
          op: 'batchAppend',
          sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
          records: newRfpRecords,
          headers: rfpHeaders,
          auditMeta: createAuditMeta,
        },
      ];
      if (opUpdates.length > 0) {
        multiOps.push({
          op: 'batchUpdate',
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          updates: opUpdates,
          auditMeta: buildAuditMeta({
            actorUsername,
            moduleSource: 'RFP & CV Disbursement (Cancel & Transfer)',
            actionType: 'UPDATE',
            recordKey: sourceGroup.rfpNo,
            summary: `Reconciled ${opUpdates.length} Online_Payment row(s) during RFP transfer from ${sourceGroup.rfpNo}`,
          }),
        });
      }
      if (opRequeuePayloads.length > 0) {
        multiOps.push({
          op: 'batchAppend',
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          headerRowIndex: 1,
          records: opRequeuePayloads,
          headers: opHeaders,
          createIfMissing: true,
          auditMeta: buildAuditMeta({
            actorUsername,
            moduleSource: 'RFP & CV Disbursement (Cancel & Transfer)',
            actionType: 'CREATE',
            recordKey: sourceGroup.rfpNo,
            summary: `Re-queued ${opRequeuePayloads.length} untransferred Online/PRF bill(s) to Online_Payment (Paid) after cancelling ${sourceGroup.rfpNo}`,
          }),
        });
      }
      if (cvOrCarryOverRecords.length > 0) {
        multiOps.push({
          op: 'batchAppend',
          sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
          records: cvOrCarryOverRecords,
          headers: cvOrHeaders,
          createIfMissing: true,
          auditMeta: buildAuditMeta({
            actorUsername,
            moduleSource: 'RFP & CV Disbursement (Cancel & Transfer)',
            actionType: 'CREATE',
            recordKey: createdRfpNos.join(', '),
            summary: `Carried over ${cvOrCarryOverRecords.length} online receipt(s) from Cancelled RFP ${sourceGroup.rfpNo} to ${createdRfpNos.join(', ')}`,
          }),
        });
      }

      await appsScriptPost(dbConfig.appsScriptUrl, {
        action: 'opsMultiWrite',
        spreadsheetId,
        auditMeta: cancelAuditMeta,
        operations: multiOps,
      });
      executedAtomically = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('Unsupported operational action: opsMultiWrite')) {
        legacyMultiWriteUrls.add(urlKey);
      } else {
        throw err;
      }
    }
  }

  if (!executedAtomically) {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsBatchUpdateRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      updates: rfpCancelUpdates,
      auditMeta: cancelAuditMeta,
    });
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsBatchAppendRows',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      records: newRfpRecords,
      headers: rfpHeaders,
      auditMeta: createAuditMeta,
    });
    if (opUpdates.length > 0) {
      await appsScriptPost(dbConfig.appsScriptUrl, {
        action: 'opsBatchUpdateRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
        updates: opUpdates,
        auditMeta: cancelAuditMeta,
      });
    }
    if (opRequeuePayloads.length > 0) {
      await appsScriptPost(dbConfig.appsScriptUrl, {
        action: 'opsBatchAppendRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
        headerRowIndex: 1,
        records: opRequeuePayloads,
        headers: opHeaders,
        createIfMissing: true,
        auditMeta: cancelAuditMeta,
      });
    }
    if (cvOrCarryOverRecords.length > 0) {
      await appsScriptPost(dbConfig.appsScriptUrl, {
        action: 'opsBatchAppendRows',
        spreadsheetId,
        sheetName: OPERATIONAL_BILLING_TABS.CV_OR,
        records: cvOrCarryOverRecords,
        headers: cvOrHeaders,
        createIfMissing: true,
        auditMeta: createAuditMeta,
      });
    }
  }

  // Migrate recorded prior Online_Payment statuses from the old RFP key to each new RFP key
  if (isOnlineLiq) {
    const priorBySoaId = new Map<string, string>();
    for (const item of cancelImpact.onlineRestores) {
      if (item.op.soaId) {
        priorBySoaId.set(item.op.soaId.trim().toLowerCase(), item.restoreStatus);
      }
    }
    for (const target of activeTargets) {
      const priorEntries = target.lines.map((l) => ({
        soaId: l.soaId,
        accountNo: l.accountNo,
        priorStatus:
          (l.soaId && priorBySoaId.get(l.soaId.trim().toLowerCase())) ||
          l.priorOnlineStatus ||
          'Paid',
      }));
      recordOnlinePriorStatuses(target.rfpNo.trim(), priorEntries);
    }
    clearOnlinePriorStatusesForRfp(sourceGroup.rfpNo);
  }

  invalidateBillingSnapshotCache();
  return {
    createdRfpNos,
    createdRowCount: newRfpRecords.length,
    returnedSoaCount,
  };
}

/* ======================= HISTORICAL ACCOUNT LEDGER BUILDER ======================= */

function monthIndexFromName(month: string): number {
  const norm = normalizeMonthName(month).toLowerCase();
  const idx = SOA_MONTH_OPTIONS.findIndex((m) => m.toLowerCase() === norm);
  return idx >= 0 ? idx + 1 : 0;
}

/**
 * Builds a chronological historical ledger for an account (combining Migrated_Bills_2026,
 * RFP_Request, SOA, Online_Payment, and CV_OR) for both the half-letter printable RFP
 * attachment and the full Reports â†’ Account Ledger Report.
 */
interface LedgerSnapshotIndex {
  migratedByAcct: Map<string, MigratedBillRecord[]>;
  soaByAcct: Map<string, SoaRecord[]>;
  rfpByAcct: Map<string, RfpRecord[]>;
  onlineByAcct: Map<string, OnlinePaymentRecord[]>;
  cvOrByRfp: Map<string, CvOrRecord[]>;
  rfpAccountCountByRfpNo: Map<string, number>;
}

const ledgerSnapshotIndexCache = new WeakMap<BillingWorkspaceSnapshot, LedgerSnapshotIndex>();

function getOrBuildLedgerSnapshotIndex(snapshot: BillingWorkspaceSnapshot): LedgerSnapshotIndex {
  const cached = ledgerSnapshotIndexCache.get(snapshot);
  if (cached) return cached;

  const migratedByAcct = new Map<string, MigratedBillRecord[]>();
  for (const mig of snapshot.migratedAll || []) {
    const k = normalizeAccountKey(mig.accountNo);
    if (!k) continue;
    const list = migratedByAcct.get(k);
    if (list) list.push(mig);
    else migratedByAcct.set(k, [mig]);
  }

  const soaByAcct = new Map<string, SoaRecord[]>();
  for (const soa of snapshot.soaAll || []) {
    const k = normalizeAccountKey(soa.accountNo);
    if (!k) continue;
    const list = soaByAcct.get(k);
    if (list) list.push(soa);
    else soaByAcct.set(k, [soa]);
  }

  const rfpByAcct = new Map<string, RfpRecord[]>();
  const rfpAccountCountByRfpNo = new Map<string, number>();
  for (const rfp of snapshot.rfpAll || []) {
    if (!rfp.isCancelled && rfp.rfpNo) {
      const rk = buildRfpCompositeKey(rfp.developer, rfp.rfpNo);
      rfpAccountCountByRfpNo.set(rk, (rfpAccountCountByRfpNo.get(rk) || 0) + 1);
    }
    const k = normalizeAccountKey(rfp.accountNo);
    if (!k) continue;
    const list = rfpByAcct.get(k);
    if (list) list.push(rfp);
    else rfpByAcct.set(k, [rfp]);
  }

  const onlineByAcct = new Map<string, OnlinePaymentRecord[]>();
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    const k = normalizeAccountKey(op.accountNo);
    if (!k) continue;
    const list = onlineByAcct.get(k);
    if (list) list.push(op);
    else onlineByAcct.set(k, [op]);
  }

  const cvOrByRfp = new Map<string, CvOrRecord[]>();
  for (const rec of snapshot.cvOrAll || []) {
    if (!rec.rfpNo) continue;
    const k = buildRfpCompositeKey(rec.developer, rec.rfpNo);
    const list = cvOrByRfp.get(k);
    if (list) list.push(rec);
    else cvOrByRfp.set(k, [rec]);
  }

  const built: LedgerSnapshotIndex = {
    migratedByAcct,
    soaByAcct,
    rfpByAcct,
    onlineByAcct,
    cvOrByRfp,
    rfpAccountCountByRfpNo,
  };
  ledgerSnapshotIndexCache.set(snapshot, built);
  return built;
}

export function buildAccountHistoricalLedger(
  accountNo: string,
  snapshot: BillingWorkspaceSnapshot,
  targetRfpNo?: string,
  preindexedCvOrByRfp?: Map<string, CvOrRecord[]>,
  options?: { includeCancelled?: boolean }
): AccountLedgerRow[] {
  const normTarget = normalizeAccountKey(accountNo);
  if (!normTarget) return [];
  const linkedNormKeys =
    snapshot.accountEquivalenceMap?.get(normTarget) || new Set<string>([normTarget]);
  const includeCancelled = Boolean(options?.includeCancelled);

  // O(1) WeakMap-cached per-snapshot index (eliminates 5,000+ row full-table scans on every ledger call)
  const snapIdx = getOrBuildLedgerSnapshotIndex(snapshot);
  const cvOrByRfp = preindexedCvOrByRfp || snapIdx.cvOrByRfp;

  // Index Online_Payment rows by SOA ID for payment channel details (only this account's linked keys)
  const onlineBySoaId = new Map<string, OnlinePaymentRecord>();
  for (const key of linkedNormKeys) {
    const ops = snapIdx.onlineByAcct.get(key);
    if (!ops) continue;
    for (const op of ops) {
      if (op.soaId) {
        onlineBySoaId.set(op.soaId.trim().toLowerCase(), op);
      }
    }
  }

  const rowsByPeriodKey = new Map<string, AccountLedgerRow>();

  // 1. Seed from Migrated_Bills_2026 (only rows matching this account's linked keys)
  for (const acctKey of linkedNormKeys) {
    const migRows = snapIdx.migratedByAcct.get(acctKey);
    if (!migRows) continue;
    for (const mig of migRows) {
      if (mig.isPromotedToLive) continue;
      if ((mig.isCancelled || mig.isDuplicateSuperseded) && !includeCancelled) continue;
      const yr = Number(mig.year) || 2026;
      const mo = monthIndexFromName(mig.month);
      const migAmount = mig.amount || mig.rfpAmount || '';
      const migTreatment = classifySoaBillingTreatment({
        type: mig.type || 'Bills',
        totalDue: migAmount,
        isCancelled: Boolean(mig.isCancelled),
      });
      const key = `mig-${yr}-${String(mo).padStart(2, '0')}-${mig.type.toLowerCase()}-${mig.rfpNo || mig.referenceId}-${mig.rowIndex}`;
      rowsByPeriodKey.set(key, {
        id: `mig-${mig.rowIndex}`,
        source: 'Migrated_Bills_2026',
        year: mig.year || '2026',
        month: mig.month || '—',
        sortKey: yr * 100 + mo,
        periodLabel: `${mig.month || '—'} ${mig.year || ''}`.trim(),
        cycleFrom: mig.dateFrom || '',
        cycleTo: mig.dateTo || '',
        dueDate: mig.dueDate || '',
        siteSubDate: mig.dateSubmitted || '',
        consumption: mig.consumption || '—',
        amount: migAmount,
        currentCharge: migAmount,
        arrearAmount: '',
        billingTreatment: migTreatment.treatment,
        advanceDeposit: migTreatment.advanceDepositAmount,
        advanceApplied: migTreatment.advanceApplied,
        creditRemaining: migTreatment.creditRemaining,
        rfpNo: mig.rfpNo || '—',
        rfpDate: mig.rfpDate || '',
        cvNo: mig.cvNo || '—',
        cvDate: mig.cvDate || '',
        cvReceivedDate: mig.cvReceivedDate || '',
        paymentDate: mig.paymentDate || '',
        orSummary: mig.orSummary || mig.receiptTypes || '',
        status: mig.isCancelled
          ? 'Cancelled'
          : mig.isDuplicateSuperseded
            ? 'Duplicate (Superseded)'
            : !migTreatment.requiresDisbursement && !mig.rfpNo
              ? resolveUnlinkedSoaLifecycleStatus(false, migTreatment)
              : mig.status || 'Migrated',
        soaId: mig.referenceId || '',
        transactionType: mig.type || 'Bills',
        biller: mig.biller || '',
        site: mig.site || '',
        developer: mig.developer || '',
        payType: mig.payType || '',
        rfpAmount: mig.rfpAmount || mig.amount,
        rfpStatus: mig.status || '',
        expectedEbanking: mig.expectedEbanking || '',
        isCancelled: Boolean(mig.isCancelled),
        cancelReason: mig.rfpCancel || mig.migrationNotes || '',
        link: mig.link || '',
        orReceipts: [],
      });
    }
  }

  // 2. Add SOA rows (only rows matching this account's linked keys)
  const soaById = new Map<string, SoaRecord>();
  for (const acctKey of linkedNormKeys) {
    const soaRows = snapIdx.soaByAcct.get(acctKey);
    if (!soaRows) continue;
    for (const soa of soaRows) {
      if (soa.soaId) soaById.set(soa.soaId.trim().toLowerCase(), soa);
      if (soa.isCancelled && !includeCancelled) continue;
      const yr = Number(soa.year) || 0;
      const mo = monthIndexFromName(soa.month);
      const opRec = soa.soaId ? onlineBySoaId.get(soa.soaId.trim().toLowerCase()) : undefined;
      const key = `soa-${yr}-${String(mo).padStart(2, '0')}-${soa.soaId || soa.rowIndex}`;
      rowsByPeriodKey.set(key, {
        id: `soa-${soa.rowIndex}`,
        source: 'SOA',
        year: soa.year,
        month: soa.month,
        sortKey: yr * 100 + mo,
        periodLabel: `${soa.month || '—'} ${soa.year || ''}`.trim(),
        cycleFrom: soa.from,
        cycleTo: soa.to,
        dueDate: soa.dueDate || '',
        siteSubDate: soa.dateSubmitted || '',
        consumption: soa.consumption || '—',
        amount: soa.totalDue !== '' ? soa.totalDue : soa.currentDue,
        currentCharge: soa.currentDue,
        arrearAmount: soa.arrear,
        billingTreatment: soa.billingTreatment,
        advanceDeposit: soa.advanceDepositAmount,
        advanceApplied: soa.advanceApplied,
        creditRemaining: soa.creditRemaining,
        rfpNo: soa.matchedRfpRef || '—',
        rfpDate: '',
        cvNo: soa.matchedCvNo || '—',
        cvDate: '',
        paymentDate: '',
        orSummary: '',
        status: soa.lifecycleStatus,
        soaId: soa.soaId,
        transactionType: soa.type,
        biller: soa.payee,
        site: soa.site,
        developer: soa.developer,
        payType: opRec?.payType || soa.recommendedPayType || '',
        onlinePaymentStatus: opRec?.status || soa.onlinePaymentStatus || '',
        onlinePaymentDateAdded: opRec?.dateAdded || '',
        onlinePayType: opRec?.payType || '',
        orReceipts: [],
        isCancelled: soa.isCancelled,
        link: soa.link || opRec?.link || '',
      });
    }
  }

  const rfpAccountCountByRfpNo = snapIdx.rfpAccountCountByRfpNo;

  // 3. Merge/overlay RFP_Request rows (only rows matching this account's linked keys)
  for (const acctKey of linkedNormKeys) {
    const rfpRows = snapIdx.rfpByAcct.get(acctKey);
    if (!rfpRows) continue;
    for (const rfp of rfpRows) {
      if (rfp.isCancelled && !includeCancelled) continue;
    const yr = Number(rfp.year) || 0;
    const mo = monthIndexFromName(rfp.month);
    const matchedSoa = rfp.requestId ? soaById.get(rfp.requestId.trim().toLowerCase()) : undefined;
    const matchedOp = rfp.requestId ? onlineBySoaId.get(rfp.requestId.trim().toLowerCase()) : undefined;
    const rfpCompositeKey = rfp.rfpNo ? buildRfpCompositeKey(rfp.developer, rfp.rfpNo) : '';
    const allRfpOrs = rfp.rfpNo ? getCvOrForRfp(cvOrByRfp, rfp.developer, rfp.rfpNo) : [];
    const rfpRowCount = rfpCompositeKey ? rfpAccountCountByRfpNo.get(rfpCompositeKey) || 1 : 1;
    // Strictly show only receipts belonging to this account (or its linked AccntID numbers).
    const ors = allRfpOrs.filter((o) => {
      if (o.accountNo) {
        return linkedNormKeys.has(normalizeAccountKey(o.accountNo));
      }
      return rfpRowCount <= 1;
    });
    const orSummary =
      ors.length > 0
        ? ors
            .map((o) => {
              const parts = [o.receiptType, o.receiptNo].filter(Boolean).join(' #');
              return parts || o.receiptDate;
            })
            .filter(Boolean)
            .slice(0, 3)
            .join('; ')
        : '';
    const resolvedPaymentDate =
      rfp.paymentDate ||
      ors.find((o) => o.receiptDate)?.receiptDate ||
      (rfp.isOnlineLiquidation ? matchedOp?.dateAdded || '' : '') ||
      rfp.cvDate ||
      '';

    // Remove matching active SOA entry when active RFP supersedes it so we don't duplicate the same billing period
    if (matchedSoa && !rfp.isCancelled) {
      const soaKey = `soa-${Number(matchedSoa.year) || 0}-${String(
        monthIndexFromName(matchedSoa.month)
      ).padStart(2, '0')}-${matchedSoa.soaId || matchedSoa.rowIndex}`;
      rowsByPeriodKey.delete(soaKey);
    }

    const effectiveAmount = rfp.rfpAmount || matchedSoa?.totalDue || '';
    const isAdvRfp =
      (rfp.rfpNo || '').trim().toUpperCase().endsWith('-ADV') ||
      (rfp.payType || '').trim().toUpperCase() === 'ADVANCE';
    const rfpTreatment = classifySoaBillingTreatment({
      type: rfp.transactionType || matchedSoa?.type || 'Bills',
      arrear: matchedSoa?.arrear,
      currentDue: matchedSoa?.currentDue,
      totalDue: isAdvRfp ? (matchedSoa?.totalDue || effectiveAmount) : effectiveAmount,
      isCancelled: rfp.isCancelled,
    });

    const rfpKey = `rfp-${rfp.isCancelled ? 'cancelled-' : ''}${yr}-${String(mo).padStart(2, '0')}-${rfp.rfpNo || rfp.rowIndex}-${rfp.rowIndex}`;
    rowsByPeriodKey.set(rfpKey, {
      id: `rfp-${rfp.rowIndex}`,
      source: 'RFP_Request',
      year: rfp.year,
      month: rfp.month,
      sortKey: yr * 100 + mo,
      periodLabel: `${rfp.month || '—'} ${rfp.year || ''}`.trim(),
      cycleFrom: rfp.dateFrom || matchedSoa?.from || '',
      cycleTo: rfp.dateTo || matchedSoa?.to || '',
      dueDate: rfp.dueDate || matchedSoa?.dueDate || '',
      siteSubDate: rfp.submitted || matchedSoa?.dateSubmitted || '',
      consumption: rfp.consumption || matchedSoa?.consumption || '—',
      amount: effectiveAmount,
      currentCharge: matchedSoa?.currentDue || effectiveAmount,
      arrearAmount: matchedSoa?.arrear || '',
      billingTreatment: rfpTreatment.treatment,
      advanceDeposit: rfpTreatment.advanceDepositAmount,
      advanceApplied: rfpTreatment.advanceApplied,
      creditRemaining: rfpTreatment.creditRemaining,
      rfpNo: rfp.rfpNo || '—',
      rfpDate: rfp.rfpDate || '',
      cvNo: rfp.cvNumber || '—',
      cvDate: rfp.cvDate || '',
      paymentDate: rfp.isCancelled ? '' : resolvedPaymentDate,
      orSummary: rfp.isCancelled ? '' : orSummary,
      status: rfp.isCancelled
        ? 'Cancelled'
        : rfp.rfpStatus ||
          (ors.length > 0
            ? 'Paid'
            : rfp.cvNumber
            ? rfp.isOnlineLiquidation
              ? 'Paid & Liquidated'
              : 'Cheque Released'
            : 'RFP Processing'),
      isCurrentTarget: Boolean(
        !rfp.isCancelled &&
          targetRfpNo &&
          rfp.rfpNo.trim().toLowerCase() === targetRfpNo.trim().toLowerCase()
      ),
      soaId: rfp.requestId || matchedSoa?.soaId || '',
      transactionType: rfp.transactionType || matchedSoa?.type || 'Bills',
      biller: rfp.biller || matchedSoa?.payee || '',
      site: rfp.site || matchedSoa?.site || '',
      developer: rfp.developer || matchedSoa?.developer || '',
      rfpCategory: rfp.rfpCategory || (rfp.isOnlineLiquidation ? 'Online Liquidation' : 'Regular'),
      payType: rfp.payType || '',
      rfpAmount: rfp.rfpAmount || '',
      rfpStatus: rfp.rfpStatus || '',
      expectedEbanking: rfp.expectedEbanking || '',
      cvReceivedDate: rfp.cvReceivedDate || '',
      orReceipts: rfp.isCancelled ? [] : ors,
      onlinePaymentStatus: matchedOp?.status || matchedSoa?.onlinePaymentStatus || '',
      onlinePaymentDateAdded: matchedOp?.dateAdded || '',
      onlinePayType: matchedOp?.payType || '',
      isOnlineLiquidation: rfp.isOnlineLiquidation,
      isCancelled: rfp.isCancelled,
      cancelReason: rfp.rfpCancel || '',
      link: rfp.link || matchedSoa?.link || matchedOp?.link || '',
    });
    }
  }

  // 4. Sort chronologically (Advance Deposits -> Regular Bills -> Non-Bill SOAs) and compute running Advance Balance
  const sorted = Array.from(rowsByPeriodKey.values()).sort((a, b) => {
    if (a.sortKey !== b.sortKey) return a.sortKey - b.sortKey;
    const rankA =
      a.billingTreatment === 'advance_deposit'
        ? 0
        : isNonBillConnectedSoaType(a.transactionType)
        ? 2
        : 1;
    const rankB =
      b.billingTreatment === 'advance_deposit'
        ? 0
        : isNonBillConnectedSoaType(b.transactionType)
        ? 2
        : 1;
    if (rankA !== rankB) return rankA - rankB;
    return a.id.localeCompare(b.id);
  });

  let runningBalance = 0;
  for (const row of sorted) {
    if (row.isCancelled || isNonBillConnectedSoaType(row.transactionType)) {
      row.runningAdvanceBalance = Number(runningBalance.toFixed(2));
      continue;
    }
    const treatment = row.billingTreatment || 'standard';
    if (treatment === 'advance_deposit') {
      runningBalance = Math.max(0, runningBalance + (row.advanceDeposit || 0));
    } else if (treatment === 'overpayment_credit') {
      // Negative Total Due explicitly reports the remaining biller credit balance
      runningBalance = Math.max(0, row.creditRemaining || 0);
    } else if (treatment === 'full_advance' || treatment === 'partial_advance') {
      runningBalance = Math.max(0, runningBalance - (row.advanceApplied || 0));
    }
    row.runningAdvanceBalance = Number(runningBalance.toFixed(2));
  }

  return sorted;
}

/**
 * Summarizes advance deposits, advance credits applied, zero bills, and current remaining
 * advance/credit balance across an account's historical ledger rows.
 */
export function computeAccountAdvanceSummary(
  ledgerRows: AccountLedgerRow[]
): AccountAdvanceSummary {
  let totalAdvanceDeposited = 0;
  let totalAdvanceApplied = 0;
  let currentAdvanceBalance = 0;
  let advanceDepositCount = 0;
  let partialAdvanceCount = 0;
  let fullAdvanceCount = 0;
  let overpaymentCount = 0;
  let zeroBillCount = 0;
  let latestCreditSource = '';

  for (const row of ledgerRows) {
    if (row.isCancelled) continue;
    const tr = row.billingTreatment || 'standard';
    if (tr === 'advance_deposit') {
      advanceDepositCount += 1;
      totalAdvanceDeposited += row.advanceDeposit || 0;
      if ((row.runningAdvanceBalance || 0) > 0.005) {
        latestCreditSource = `${row.periodLabel || 'Prior'} Advance Payment`;
      }
    } else if (tr === 'partial_advance') {
      partialAdvanceCount += 1;
      totalAdvanceApplied += row.advanceApplied || 0;
    } else if (tr === 'full_advance') {
      fullAdvanceCount += 1;
      totalAdvanceApplied += row.advanceApplied || 0;
    } else if (tr === 'overpayment_credit') {
      overpaymentCount += 1;
      totalAdvanceApplied += row.advanceApplied || 0;
      if ((row.creditRemaining || 0) > 0.005) {
        latestCreditSource = `${row.periodLabel || 'Prior'} Overpayment Credit`;
      }
    } else if (tr === 'zero_bill') {
      zeroBillCount += 1;
    }
    if (typeof row.runningAdvanceBalance === 'number') {
      currentAdvanceBalance = row.runningAdvanceBalance;
    }
  }

  const hasAdvanceActivity =
    advanceDepositCount > 0 ||
    partialAdvanceCount > 0 ||
    fullAdvanceCount > 0 ||
    overpaymentCount > 0 ||
    zeroBillCount > 0 ||
    currentAdvanceBalance > 0.005;

  return {
    totalAdvanceDeposited: Number(totalAdvanceDeposited.toFixed(2)),
    totalAdvanceApplied: Number(totalAdvanceApplied.toFixed(2)),
    currentAdvanceBalance: Number(currentAdvanceBalance.toFixed(2)),
    hasAdvanceActivity,
    advanceDepositCount,
    partialAdvanceCount,
    fullAdvanceCount,
    overpaymentCount,
    zeroBillCount,
    latestCreditSource,
  };
}

/* ======================= DRIVE / SCAN LINK PARSER ======================= */

export interface ResolvedDocumentPreview {
  kind: 'drive_file' | 'drive_folder' | 'direct_image' | 'direct_pdf' | 'external_web' | 'none';
  originalUrl: string;
  embedUrl: string;
}

export function resolveDocumentPreviewUrl(rawLink: string | undefined): ResolvedDocumentPreview {
  const url = (rawLink || '').trim();
  if (!url || !/^https?:\/\//i.test(url)) {
    return { kind: 'none', originalUrl: url, embedUrl: '' };
  }

  // Google Drive File: https://drive.google.com/file/d/<FILE_ID>/view...
  const driveFileMatch = /drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i.exec(url);
  if (driveFileMatch) {
    return {
      kind: 'drive_file',
      originalUrl: url,
      embedUrl: `https://drive.google.com/file/d/${driveFileMatch[1]}/preview`,
    };
  }

  // Google Drive open/uc file: https://drive.google.com/open?id=<ID> or uc?id=<ID>
  const driveOpenMatch = /drive\.google\.com\/(?:open|uc)\?.*[?&]?id=([a-zA-Z0-9_-]+)/i.exec(url);
  if (driveOpenMatch) {
    return {
      kind: 'drive_file',
      originalUrl: url,
      embedUrl: `https://drive.google.com/file/d/${driveOpenMatch[1]}/preview`,
    };
  }

  // Google Drive Folder: https://drive.google.com/drive/folders/<FOLDER_ID>
  const driveFolderMatch = /drive\.google\.com\/drive\/(?:u\/\d+\/)?folders\/([a-zA-Z0-9_-]+)/i.exec(
    url
  );
  if (driveFolderMatch) {
    return {
      kind: 'drive_folder',
      originalUrl: url,
      embedUrl: `https://drive.google.com/embeddedfolderview?id=${driveFolderMatch[1]}#list`,
    };
  }

  // Direct image link
  if (/\.(png|jpe?g|webp|gif|bmp)(\?.*)?$/i.test(url)) {
    return { kind: 'direct_image', originalUrl: url, embedUrl: url };
  }

  // Direct PDF link
  if (/\.pdf(\?.*)?$/i.test(url)) {
    return { kind: 'direct_pdf', originalUrl: url, embedUrl: url };
  }

  return { kind: 'external_web', originalUrl: url, embedUrl: url };
}

export const LEGACY_MIGRATION_SOURCE_SPREADSHEET_ID =
  '1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc';

/* ============= TRANSITORY CUTOVER & FORMULA-SAFE TEST DATA WIPE APIs ============= */

const NON_RFP_PLACEHOLDERS = new Set([
  '',
  '-',
  'â€”',
  'n/a',
  'na',
  'none',
  'null',
  'no rfp',
  'for rfp',
  'pending',
  'prf',
  'for prf',
  'tbd',
]);

const NON_CV_PLACEHOLDERS = new Set([
  '',
  '-',
  'â€”',
  'n/a',
  'na',
  'none',
  'null',
  'no cv',
  'for cv',
  'pending',
  'tbd',
]);

export function hasRealRfpNo(rfpNo: string | undefined): boolean {
  const norm = (rfpNo || '').trim().toLowerCase();
  return norm.length > 0 && !NON_RFP_PLACEHOLDERS.has(norm);
}

export function hasRealCvNo(cvNo: string | undefined): boolean {
  const norm = (cvNo || '').trim().toLowerCase();
  return norm.length > 0 && !NON_CV_PLACEHOLDERS.has(norm);
}

export function hasRealOrInfo(rec: MigratedBillRecord): boolean {
  if ((rec.orCount || 0) > 0) return true;
  const summary = (rec.orSummary || '').trim().toLowerCase();
  if (summary && summary !== 'â€”' && summary !== '-' && summary !== 'none' && summary !== 'n/a') {
    return true;
  }
  const rTypes = (rec.receiptTypes || '').trim().toLowerCase();
  return Boolean(rTypes && rTypes !== 'â€”' && rTypes !== '-');
}

export function isMigratedPrfRecord(rec: MigratedBillRecord): boolean {
  const haystack = [
    rec.payType,
    rec.status,
    rec.migrationNotes,
    rec.expectedEbanking,
    rec.rfpNo,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return /\bprf\b/.test(haystack) || haystack.includes('prf replenish');
}

function buildSuggestedCutoverSoaId(rec: MigratedBillRecord): string {
  const raw = (rec.referenceId || '').trim();
  if (raw && !/^migrated row #/i.test(raw)) {
    return raw;
  }
  const rowNum = (rec.legacyRow || '').trim() || String(rec.rowIndex);
  return `MIG-L${rowNum}`;
}

/**
 * Classifies Migrated_Bills_2026 records into the 3 open transitory cutover buckets
 * (plus already-promoted rows) while skipping Cancelled and Duplicate_Superseded records.
 */
export function classifyMigratedForCutover(
  migratedAll: MigratedBillRecord[]
): TransitoryCutoverItem[] {
  const items: TransitoryCutoverItem[] = [];

  for (const rec of migratedAll || []) {
    if (rec.isCancelled || rec.isDuplicateSuperseded) continue;

    const isPrf = isMigratedPrfRecord(rec);
    const hasRfp = hasRealRfpNo(rec.rfpNo);
    const hasCv = hasRealCvNo(rec.cvNo);
    const hasOr = hasRealOrInfo(rec);
    const missingCv = !hasCv;
    const missingOr = !hasOr;
    const suggestedSoaId = buildSuggestedCutoverSoaId(rec);

    if (rec.isPromotedToLive) {
      const targetTabs: Array<'SOA' | 'Online_Payment' | 'RFP_Request'> = hasRfp
        ? ['SOA', 'RFP_Request']
        : isPrf
        ? ['SOA', 'Online_Payment']
        : ['SOA'];
      items.push({
        record: rec,
        bucket: 'promoted',
        isPrf,
        hasRfp,
        hasCv,
        hasOr,
        missingCv,
        missingOr,
        suggestedSoaId,
        targetTabs,
        targetLabel: targetTabs.join(' + '),
      });
      continue;
    }

    let bucket: TransitoryCutoverBucket | null = null;
    let targetTabs: Array<'SOA' | 'Online_Payment' | 'RFP_Request'> = ['SOA'];

    if (!hasRfp && isPrf) {
      bucket = 'prf_no_rfp';
      targetTabs = ['SOA', 'Online_Payment'];
    } else if (!hasRfp) {
      bucket = 'no_rfp';
      targetTabs = ['SOA'];
    } else if (missingCv || missingOr) {
      bucket = 'rfp_no_cv_or';
      targetTabs = ['SOA', 'RFP_Request'];
    }

    if (!bucket) continue;

    items.push({
      record: rec,
      bucket,
      isPrf,
      hasRfp,
      hasCv,
      hasOr,
      missingCv,
      missingOr,
      suggestedSoaId,
      targetTabs,
      targetLabel: targetTabs.join(' + '),
    });
  }

  return items;
}

/**
 * Builds exact header-mapped SOA, Online_Payment, and RFP_Request records for a batch
 * of transitory cutover items (used identically by Sandbox Staging AND Permanent Promotion).
 */
export function buildTransitoryCutoverPayloads(
  items: TransitoryCutoverItem[],
  snapshot: BillingWorkspaceSnapshot,
  options: {
    actorUsername: string;
    prfOnlineStatus?: 'Auto' | 'Paid' | 'Pending';
  }
): TransitoryCutoverWriteItem[] {
  const soaHeaders =
    snapshot.soaHeaders && snapshot.soaHeaders.length > 0
      ? snapshot.soaHeaders
      : Array.from(SOA_SHEET_HEADERS);
  const onlineHeaders =
    snapshot.onlinePaymentHeaders && snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);
  const rfpHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);

  const prfStatusMode = options.prfOnlineStatus || 'Auto';
  const todayFormatted = todaySheetDate();

  return items.map((item) => {
    const rec = item.record;
    const soaId = item.suggestedSoaId;
    const yearNum = Number(normalizeYearValue(rec.year));
    const amtNum = formatOptionalNumericForSheet(rec.rfpAmount || rec.amount);

    const soaRecord = mapCanonicalFieldsToLiveHeaders(soaHeaders, [
      { aliases: ['SOA ID', 'SOA_ID'], value: soaId },
      { aliases: ['Type', 'Transaction Type'], value: rec.type || 'Bills' },
      {
        aliases: ['Year', 'Billing Year'],
        value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : rec.year || '2026',
      },
      { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(rec.month) },
      { aliases: ['Account No', 'Account_No', 'AccountNo', 'Account Number'], value: rec.accountNo },
      { aliases: ['Payee', 'Biller', 'Utility', 'Provider'], value: rec.biller },
      { aliases: ['Site', 'Site Code', 'SiteCode'], value: rec.site },
      {
        aliases: ['Date Submitted', 'Submitted At', 'Submitted Date', 'Submitted'],
        value: formatIsoDateForSheet(rec.dateSubmitted || ''),
      },
      { aliases: ['Link', 'Drive Folder Link', 'Drive Link'], value: rec.link || '' },
      { aliases: ['Developer', 'Company'], value: rec.developer },
      { aliases: ['From', 'Cycle From'], value: formatIsoDateForSheet(rec.dateFrom || '') },
      { aliases: ['To', 'Cycle To'], value: formatIsoDateForSheet(rec.dateTo || '') },
      { aliases: ['Due Date'], value: formatIsoDateForSheet(rec.dueDate || '') },
      { aliases: ['Grace Period'], value: '' },
      { aliases: ['Consumption'], value: rec.consumption || '' },
      { aliases: ['Arrear', 'Arrears'], value: '' },
      { aliases: ['Current Due', 'Current Amount'], value: amtNum },
      { aliases: ['Amount Before Due'], value: amtNum },
      { aliases: ['Total Due', 'Total Amount'], value: amtNum },
    ]);

    let onlinePaymentRecord: Record<string, string | number> | undefined;
    if (item.bucket === 'prf_no_rfp') {
      const resolvedPrfStatus =
        prfStatusMode === 'Auto'
          ? rec.paymentDate && rec.paymentDate.trim() !== ''
            ? 'Paid Online'
            : 'Pending'
          : prfStatusMode;
      onlinePaymentRecord = mapCanonicalFieldsToLiveHeaders(onlineHeaders, [
        { aliases: ['SOA ID', 'SOA_ID', 'SOA Ref', 'Request ID'], value: soaId },
        { aliases: ['Type', 'Transaction Type'], value: rec.type || 'Bills' },
        {
          aliases: ['Year', 'Billing Year'],
          value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : rec.year || '2026',
        },
        { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(rec.month) },
        { aliases: ['Account No', 'Account_No', 'AccountNo'], value: rec.accountNo },
        { aliases: ['Payee', 'Biller', 'Utility'], value: rec.biller },
        { aliases: ['Developer', 'Company'], value: rec.developer },
        { aliases: ['Due Date'], value: formatIsoDateForSheet(rec.dueDate || '') },
        { aliases: ['Amount Before Due'], value: amtNum },
        { aliases: ['Total Due', 'Amount', 'Total Amount'], value: amtNum },
        {
          aliases: ['Pay Type', 'Payment Type', 'Pay Method'],
          value: rec.payType || 'PRF (Online)',
        },
        { aliases: ['Link', 'Drive Folder Link'], value: rec.link || '' },
        { aliases: ['Status', 'Payment Status'], value: resolvedPrfStatus },
        { aliases: ['Date Added', 'Added Date', 'Date'], value: todayFormatted },
        { aliases: ['Added By', 'Encoded By'], value: options.actorUsername },
        ...(rec.paymentDate
          ? [{ aliases: ['Payment Date'], value: formatIsoDateForSheet(rec.paymentDate) }]
          : []),
      ]);
    }

    let rfpRecord: Record<string, string | number> | undefined;
    if (item.bucket === 'rfp_no_cv_or') {
      const rfpCategory = item.isPrf ? 'Online Liquidation' : 'Regular';
      const resolvedRfpStatus = item.hasCv
        ? 'Cheque Released'
        : item.isPrf
        ? 'For Liquidation (CV Pending)'
        : 'RFP Processing';
      rfpRecord = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
        { aliases: ['Request ID', 'SOA ID', 'SOA_ID'], value: soaId },
        { aliases: ['Account_No', 'Account No', 'AccountNo'], value: rec.accountNo },
        {
          aliases: ['Year', 'Billing Year'],
          value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : rec.year || '2026',
        },
        { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(rec.month) },
        { aliases: ['Transaction Type'], value: rec.type || 'Bills' },
        { aliases: ['Account Status'], value: 'Active' },
        { aliases: ['Biller', 'Payee'], value: rec.biller },
        { aliases: ['Site', 'Site Code'], value: rec.site },
        { aliases: ['Developer', 'Company'], value: rec.developer },
        { aliases: ['Type'], value: rfpCategory },
        {
          aliases: ['Submitted', 'Date Submitted'],
          value: formatIsoDateForSheet(rec.dateSubmitted || ''),
        },
        { aliases: ['Link', 'Drive Folder Link'], value: rec.link || '' },
        { aliases: ['Date From', 'From'], value: formatIsoDateForSheet(rec.dateFrom || '') },
        { aliases: ['Date To', 'To'], value: formatIsoDateForSheet(rec.dateTo || '') },
        { aliases: ['Due Date'], value: formatIsoDateForSheet(rec.dueDate || '') },
        { aliases: ['Consumption'], value: rec.consumption || '' },
        {
          aliases: ['Pay Type', 'Payment Type'],
          value: rec.payType || (item.isPrf ? 'PRF (Online)' : 'Cheque'),
        },
        { aliases: ['RFP No', 'RFP ID'], value: rec.rfpNo },
        { aliases: ['RFP Date'], value: formatIsoDateForSheet(rec.rfpDate || '') },
        { aliases: ['RFP Amount', 'Amount'], value: amtNum },
        { aliases: ['RFP Cancel'], value: '' },
        { aliases: ['RFP Status', 'Status'], value: resolvedRfpStatus },
        { aliases: ['CV Number', 'CV No'], value: item.hasCv ? rec.cvNo : '' },
        { aliases: ['CV Date'], value: formatIsoDateForSheet(rec.cvDate || '') },
        { aliases: ['Date Received', 'CV Received'], value: formatIsoDateForSheet(rec.cvReceivedDate || '') },
        { aliases: ['Payment Date'], value: formatIsoDateForSheet(rec.paymentDate || '') },
      ]);
    }

    return {
      migratedRow: rec.rowIndex,
      bucket: item.bucket,
      soaId,
      soaRecord,
      onlinePaymentRecord,
      rfpRecord,
    };
  });
}

/**
 * Formula-Safe Operational Test Data Wipe (Code.gs v2.7.0).
 * Clears selected live test tabs (SOA, Online_Payment, RFP_Request, CV_OR) while preserving
 * headers and all formula cells (e.g. RFP_Request 1,000-row formula grid).
 */
export async function wipeOperationalTestDataSafe(
  dbConfig: DatabaseConfig,
  options: {
    confirmPhrase: string;
    tabs: WipeableTestTab[];
    includeTransitorySandbox: boolean;
    resetPromotedTags: boolean;
    actor?: { username?: string; role?: string };
  }
): Promise<WipeOperationalTestDataResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Wiping operational test data requires the deployed Apps Script URL.');
  }
  const res = await appsScriptPost<WipeOperationalTestDataResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsWipeOperationalTestData',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      confirmPhrase: options.confirmPhrase,
      tabs: options.tabs,
      includeTransitorySandbox: options.includeTransitorySandbox,
      resetPromotedTags: options.resetPromotedTags,
      auditMeta: {
        actorUsername: options.actor?.username || 'admin',
        actorRole: options.actor?.role || 'administrator',
        moduleSource: 'operational_test_wipe',
      },
    },
    90000
  );
  invalidateBillingSnapshotCache();
  return res;
}


export async function fetchTransitorySandbox(
  dbConfig: DatabaseConfig
): Promise<TransitorySandboxSnapshot> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Transitory sandbox requires the deployed Apps Script URL.');
  }
  return appsScriptPost<TransitorySandboxSnapshot>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsReadTransitorySandbox',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    },
    60000
  );
}

export async function stageTransitorySandbox(
  dbConfig: DatabaseConfig,
  payload: {
    items: TransitoryCutoverWriteItem[];
    soaHeaders: string[];
    onlinePaymentHeaders: string[];
    rfpHeaders: string[];
    batchId?: string;
    actor?: { username?: string; role?: string };
  }
): Promise<TransitoryStageResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Staging transitory sandbox requires the deployed Apps Script URL.');
  }
  return appsScriptPost<TransitoryStageResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsStageTransitorySandbox',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      items: payload.items,
      soaHeaders: payload.soaHeaders,
      onlinePaymentHeaders: payload.onlinePaymentHeaders,
      rfpHeaders: payload.rfpHeaders,
      batchId: payload.batchId,
      auditMeta: {
        actorUsername: payload.actor?.username || 'user',
        actorRole: payload.actor?.role || '',
        moduleSource: 'Legacy Cutover (Sandbox)',
      },
    },
    120000
  );
}

export async function clearTransitorySandbox(
  dbConfig: DatabaseConfig,
  options: {
    migratedRows?: number[];
    deleteTabs?: boolean;
    actor?: { username?: string; role?: string };
  }
): Promise<TransitoryClearSandboxResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Clearing transitory sandbox requires the deployed Apps Script URL.');
  }
  return appsScriptPost<TransitoryClearSandboxResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsClearTransitorySandbox',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      migratedRows: options.migratedRows,
      deleteTabs: Boolean(options.deleteTabs),
      auditMeta: {
        actorUsername: options.actor?.username || 'user',
        actorRole: options.actor?.role || '',
        moduleSource: 'Legacy Cutover (Sandbox)',
      },
    },
    60000
  );
}

export async function promoteTransitoryToLive(
  dbConfig: DatabaseConfig,
  payload: {
    items: TransitoryCutoverWriteItem[];
    soaHeaders: string[];
    onlinePaymentHeaders: string[];
    rfpHeaders: string[];
    removeFromSandbox?: boolean;
    batchId?: string;
    actor?: { username?: string; role?: string };
  }
): Promise<TransitoryPromoteResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Promoting transitory cutover to live requires the deployed Apps Script URL.');
  }
  const res = await appsScriptPost<TransitoryPromoteResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsPromoteTransitoryToLive',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      items: payload.items,
      soaHeaders: payload.soaHeaders,
      onlinePaymentHeaders: payload.onlinePaymentHeaders,
      rfpHeaders: payload.rfpHeaders,
      removeFromSandbox: payload.removeFromSandbox !== false,
      batchId: payload.batchId,
      auditMeta: {
        actorUsername: payload.actor?.username || 'user',
        actorRole: payload.actor?.role || '',
        moduleSource: 'Legacy Cutover (Permanent Live)',
      },
    },
    120000
  );
  invalidateBillingSnapshotCache();
  invalidateMigratedSessionCache();
  return res;
}

/* ==================== ACCOUNT & BILLER MANAGEMENT CRUD + MIGRATION (v1.9.0) ==================== */

export function generateNextAccntId(existingAccounts: MasterAccountRecord[]): string {
  let maxNum = 0;
  for (const acc of existingAccounts || []) {
    const m = /^ACC-(\d+)$/i.exec((acc.accntId || '').trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `ACC-${String(maxNum + 1).padStart(4, '0')}`;
}

export function generateNextBillerId(existingBillers: BillerRecord[]): string {
  let maxNum = 0;
  for (const b of existingBillers || []) {
    const m = /^BIL-(\d+)$/i.exec((b.billerId || '').trim());
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `BIL-${String(maxNum + 1).padStart(3, '0')}`;
}

export async function createMasterAccount(
  dbConfig: DatabaseConfig,
  input: {
    date: string;
    accntId: string;
    type: string;
    group: string;
    area: string;
    site: string;
    smeType?: string;
    biller: string;
    modifier: string;
    accountNo: string;
    accountNoAlt: string;
    usedFor: string;
    location?: string;
    status: string;
    remarks?: string;
    actorUsername: string;
    actorRole?: string;
  }
): Promise<void> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Creating an account requires the deployed Apps Script URL.');
  }
  const effectiveDate = input.date || new Date().toISOString().slice(0, 10);
  const accRef = `${input.accountNo.trim()}_${input.site.trim()}_${input.biller.trim()}`;
  const accountAuditBase = {
    actorUsername: input.actorUsername,
    actorRole: input.actorRole || '',
    moduleSource: 'Account Management',
    recordKey: input.accntId.trim(),
  };
  const operations: Array<Record<string, unknown>> = [
    {
      op: 'batchAppend',
      sheetName: OPERATIONAL_BILLING_TABS.LUT_ACCNTS,
      records: [
        {
          Date: effectiveDate,
          AccntID: input.accntId.trim(),
          Type: (input.type || 'POWER').trim().toUpperCase(),
          Group: input.group.trim(),
          Area: input.area.trim(),
          Site: input.site.trim(),
          'SME Type': (input.smeType || '').trim(),
          Biller: input.biller.trim(),
          Modifier: input.modifier.trim(),
          AccountRef: accRef,
          AccountNo: input.accountNo.trim(),
          AccountNoAlt: input.accountNoAlt.trim(),
          Status: (input.status || 'ACTIVE').trim().toUpperCase(),
          User: input.actorUsername,
        },
      ],
      auditMeta: buildAuditMeta({
        ...accountAuditBase,
        summary: `Created account ${input.accntId} (${input.accountNo})`,
      }),
    },
    {
      op: 'batchAppend',
      sheetName: OPERATIONAL_BILLING_TABS.LUT_ACCNT_STATUS,
      records: [
        {
          Date: effectiveDate,
          AccountNo: input.accountNo.trim(),
          Status: (input.status || 'ACTIVE').trim().toUpperCase(),
          AccntID: input.accntId.trim(),
          Remarks: (input.remarks || 'Initial account registration').trim(),
          User: input.actorUsername,
        },
      ],
      auditMeta: buildAuditMeta({
        ...accountAuditBase,
        summary: `Initial status ${input.status || 'ACTIVE'} for ${input.accntId}`,
      }),
    },
  ];
  const initialLocation = (input.location || '').trim();
  if (input.usedFor.trim() || initialLocation) {
    operations.push({
      op: 'batchAppend',
      sheetName: OPERATIONAL_BILLING_TABS.LUT_ACCNT_USAGE,
      records: [
        {
          Date: effectiveDate,
          'Account ID': input.accntId.trim(),
          AccountNo: input.accountNo.trim(),
          'Used For': input.usedFor.trim(),
          Location: initialLocation,
        },
      ],
      auditMeta: buildAuditMeta({
        ...accountAuditBase,
        summary: `Initial usage/location for ${input.accntId}: ${input.usedFor.trim()}${initialLocation ? ` (${initialLocation})` : ''}`,
      }),
    });
  }

  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsMultiWrite',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    operations,
    auditMeta: buildAuditMeta({
      ...accountAuditBase,
      summary: `Created account ${input.accntId} (${input.accountNo})`,
    }),
  });
  invalidateBillingSnapshotCache();
}

export async function appendAccountSnapshot(
  dbConfig: DatabaseConfig,
  input: {
    date: string;
    accntId: string;
    type: string;
    group: string;
    area: string;
    site: string;
    smeType?: string;
    biller: string;
    modifier: string;
    accountNo: string;
    accountNoAlt: string;
    status: string;
    summary: string;
    actorUsername: string;
    actorRole?: string;
  }
): Promise<void> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Updating account snapshots requires the deployed Apps Script URL.');
  }
  const effectiveDate = input.date || new Date().toISOString().slice(0, 10);
  const accRef = `${input.accountNo.trim()}_${input.site.trim()}_${input.biller.trim()}`;
  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsAppendRow',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    sheetName: OPERATIONAL_BILLING_TABS.LUT_ACCNTS,
    record: {
      Date: effectiveDate,
      AccntID: input.accntId.trim(),
      Type: (input.type || 'POWER').trim().toUpperCase(),
      Group: input.group.trim(),
      Area: input.area.trim(),
      Site: input.site.trim(),
      'SME Type': (input.smeType || '').trim(),
      Biller: input.biller.trim(),
      Modifier: input.modifier.trim(),
      AccountRef: accRef,
      AccountNo: input.accountNo.trim(),
      AccountNoAlt: input.accountNoAlt.trim(),
      Status: (input.status || 'ACTIVE').trim().toUpperCase(),
      User: input.actorUsername,
    },
    auditMeta: buildAuditMeta({
      actorUsername: input.actorUsername,
      actorRole: input.actorRole || '',
      moduleSource: 'Account Management',
      recordKey: input.accntId.trim(),
      summary: input.summary,
    }),
  });
  invalidateBillingSnapshotCache();
}

export async function appendAccountUsage(
  dbConfig: DatabaseConfig,
  input: {
    date: string;
    accntId: string;
    accountNo: string;
    usedFor: string;
    location?: string;
    actorUsername: string;
    actorRole?: string;
  }
): Promise<void> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Updating account usage requires the deployed Apps Script URL.');
  }
  const loc = (input.location || '').trim();
  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsAppendRow',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    sheetName: OPERATIONAL_BILLING_TABS.LUT_ACCNT_USAGE,
    fallbackHeaders: ['Date', 'Account ID', 'AccountNo', 'Used For', 'Location'],
    record: {
      Date: input.date || new Date().toISOString().slice(0, 10),
      'Account ID': input.accntId.trim(),
      AccountNo: input.accountNo.trim(),
      'Used For': input.usedFor.trim(),
      Location: loc,
    },
    auditMeta: buildAuditMeta({
      actorUsername: input.actorUsername,
      actorRole: input.actorRole || '',
      moduleSource: 'Account Management',
      recordKey: input.accntId.trim(),
      summary: `Logged usage/relocation for ${input.accntId}: ${input.usedFor.trim()}${loc ? ` @ ${loc}` : ''}`,
    }),
  });
  invalidateBillingSnapshotCache();
}

export async function appendAccountStatus(
  dbConfig: DatabaseConfig,
  input: {
    date: string;
    accntId: string;
    accountNo: string;
    status: string;
    remarks: string;
    actorUsername: string;
    actorRole?: string;
  }
): Promise<void> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Updating account status requires the deployed Apps Script URL.');
  }
  const normStatus = (input.status || 'ACTIVE').trim().toUpperCase();
  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsAppendRow',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    sheetName: OPERATIONAL_BILLING_TABS.LUT_ACCNT_STATUS,
    record: {
      Date: input.date || new Date().toISOString().slice(0, 10),
      AccountNo: input.accountNo.trim(),
      Status: normStatus,
      AccntID: input.accntId.trim(),
      Remarks: input.remarks.trim(),
      User: input.actorUsername,
    },
    auditMeta: buildAuditMeta({
      actorUsername: input.actorUsername,
      actorRole: input.actorRole || '',
      moduleSource: 'Account Management',
      recordKey: input.accntId.trim(),
      summary: `Updated status for ${input.accntId} (${input.accountNo}) -> ${normStatus}`,
    }),
  });
  invalidateBillingSnapshotCache();
}

export async function saveBillerRecord(
  dbConfig: DatabaseConfig,
  input: {
    rowIndex?: number;
    billerId: string;
    billerCode: string;
    billerName: string;
    legalPayeeName: string;
    utilityType: string;
    defaultPayType: string;
    defaultRfpFormat: string;
    aliases: string[];
    paymentNotes: string;
    status: string;
    actorUsername: string;
    actorRole?: string;
  }
): Promise<void> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Saving biller records requires the deployed Apps Script URL.');
  }
  const todayIso = new Date().toISOString().slice(0, 10);
  const record = {
    BillerID: input.billerId.trim(),
    BillerCode: input.billerCode.trim().toUpperCase(),
    BillerName: input.billerName.trim(),
    LegalPayeeName: input.legalPayeeName.trim(),
    UtilityType: (input.utilityType || 'POWER').trim().toUpperCase(),
    DefaultPayType: input.defaultPayType.trim(),
    DefaultRfpFormat: input.defaultRfpFormat.trim(),
    Aliases: input.aliases
      .map((a) => a.trim())
      .filter(Boolean)
      .join('|'),
    PaymentNotes: input.paymentNotes.trim(),
    Status: (input.status || 'ACTIVE').trim().toUpperCase(),
    UpdatedAt: todayIso,
    UpdatedBy: input.actorUsername,
  };

  if (input.rowIndex && input.rowIndex >= 2) {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsUpdateRow',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: OPERATIONAL_BILLING_TABS.LUT_BILLERS,
      rowIndex: input.rowIndex,
      expectedKeyColumn: 'BillerID',
      expectedKeyValue: input.billerId.trim(),
      updates: record,
      auditMeta: buildAuditMeta({
        actorUsername: input.actorUsername,
        actorRole: input.actorRole || '',
        moduleSource: 'Biller Management',
        recordKey: input.billerId.trim(),
        summary: `Updated biller ${input.billerName} (${input.billerId})`,
      }),
    });
  } else {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsAppendRow',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: OPERATIONAL_BILLING_TABS.LUT_BILLERS,
      createIfMissing: true,
      fallbackHeaders: [
        'BillerID',
        'BillerCode',
        'BillerName',
        'LegalPayeeName',
        'UtilityType',
        'DefaultPayType',
        'DefaultRfpFormat',
        'Aliases',
        'PaymentNotes',
        'Status',
        'UpdatedAt',
        'UpdatedBy',
      ],
      record,
      auditMeta: buildAuditMeta({
        actorUsername: input.actorUsername,
        actorRole: input.actorRole || '',
        moduleSource: 'Biller Management',
        recordKey: input.billerId.trim(),
        summary: `Added biller ${input.billerName} (${input.billerId})`,
      }),
    });
  }
  invalidateBillingSnapshotCache();
}

export async function inspectAccountMigration(
  dbConfig: DatabaseConfig
): Promise<AccountMigrationInspectResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Account & Biller migration discovery requires the deployed Apps Script URL.');
  }
  return appsScriptPost<AccountMigrationInspectResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsInspectAccountMigration',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    },
    120000
  );
}

export async function stageAccountMigration(
  dbConfig: DatabaseConfig,
  payload: {
    billerRows: Array<Record<string, string>>;
    accountRows: Array<Record<string, string>>;
    usageRows: Array<Record<string, string>>;
    statusRows: Array<Record<string, string>>;
    actorUsername?: string;
    actorRole?: string;
  }
): Promise<AccountMigrationStageResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Staging Account & Biller migration requires the deployed Apps Script URL.');
  }
  return appsScriptPost<AccountMigrationStageResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsStageAccountMigration',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      billerRows: payload.billerRows,
      accountRows: payload.accountRows,
      usageRows: payload.usageRows,
      statusRows: payload.statusRows,
      auditMeta: buildAuditMeta({
        actorUsername: payload.actorUsername || 'admin',
        actorRole: payload.actorRole || '',
        moduleSource: 'Account Migration (Stage)',
      }),
    },
    120000
  );
}

export async function commitAccountMigration(
  dbConfig: DatabaseConfig,
  payload: {
    confirmPhrase: string;
    overwriteExisting?: boolean;
    clearStageAfter?: boolean;
    actorUsername?: string;
    actorRole?: string;
  }
): Promise<AccountMigrationCommitResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Committing Account & Biller migration requires the deployed Apps Script URL.');
  }
  const res = await appsScriptPost<AccountMigrationCommitResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsCommitAccountMigration',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      confirmPhrase: payload.confirmPhrase,
      overwriteExisting: Boolean(payload.overwriteExisting),
      clearStageAfter: payload.clearStageAfter !== false,
      auditMeta: buildAuditMeta({
        actorUsername: payload.actorUsername || 'admin',
        actorRole: payload.actorRole || '',
        moduleSource: 'Account Migration (Commit)',
      }),
    },
    120000
  );
  invalidateBillingSnapshotCache();
  return res;
}

export async function clearAccountMigrationStage(
  dbConfig: DatabaseConfig,
  actorUsername?: string,
  actorRole?: string
): Promise<AccountMigrationClearStageResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Clearing Account & Biller stage tabs requires the deployed Apps Script URL.');
  }
  return appsScriptPost<AccountMigrationClearStageResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsClearAccountMigrationStage',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      auditMeta: buildAuditMeta({
        actorUsername: actorUsername || 'admin',
        actorRole: actorRole || '',
        moduleSource: 'Account Migration (Clear Stage)',
      }),
    },
    60000
  );
}

/* ==================== BIDIRECTIONAL PRF COMPATIBILITY ADAPTER (v1.10.0) ==================== */

export function buildPrfHelperKey(month: string, year: string, accountNo: string): string {
  const m = normalizeMonthName(month);
  const y = normalizeYearValue(year);
  const acc = extractBaseAccountNo(accountNo);
  if (!m || !y || !acc) return '';
  return `${m}_${y}_${acc}`;
}

export function buildPrfRfpKey(developer: string, rfpNo: string): string {
  const dev = (developer || '').trim().toUpperCase();
  const rfp = (rfpNo || '').trim();
  if (!dev || !rfp) return '';
  return `${dev}-${rfp}`;
}

/**
 * Builds the 26-column flat `PRF_Outbound_Feed` matrix matching `1M321Iz...!IR_RFPReq` (A:Z)
 * so `PRF Schedule` updates itself automatically via IMPORTRANGE.
 * Preserves Col W (CV Date) blank until CV is released so `Liquidation Extract` picks up
 * RFPs immediately (replenishment is often credited before CV release).
 *
 * OVERLAP PROTECTION (`excludeMigratedToLive`, default true):
 * While `PRF Schedule` uses VSTACK(POWER WATER BILLS, PRF_Outbound_Feed) during parallel cutover,
 * any 2026 row promoted from `Migrated_Bills_2026` still lives in `POWER WATER BILLS!RFP_Request`.
 * Excluding promoted rows from `PRF_Outbound_Feed` guarantees ZERO duplicate rows in `PRF Schedule`.
 */
/**
 * Adds N business days (skipping Saturdays & Sundays) to a date string and returns ISO YYYY-MM-DD.
 * Used for `Expected PRF Replenish` (4 business days from RFP Date).
 */
export function addBusinessDaysIso(rawDate: string | undefined, businessDays = 4): string {
  const iso = parseSheetDateToIso(rawDate || '');
  if (!iso) return '';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return '';
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (Number.isNaN(d.getTime())) return '';
  let added = 0;
  const step = businessDays >= 0 ? 1 : -1;
  const target = Math.abs(businessDays);
  while (added < target) {
    d.setUTCDate(d.getUTCDate() + step);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      added += 1;
    }
  }
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

export interface DriveFileBase64Payload {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  base64: string;
}

const driveFileBase64Cache = new Map<string, DriveFileBase64Payload>();

export async function fetchDriveFileBase64(
  dbConfig: DatabaseConfig,
  fileId: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<DriveFileBase64Payload> {
  const cleanId = (fileId || '').trim();
  if (!cleanId) throw new Error('Missing Google Drive fileId.');
  const cached = driveFileBase64Cache.get(cleanId);
  if (cached) return cached;
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Multi-page Drive PDF fetch requires Apps Script Bridge mode.');
  }
  const data = await appsScriptPost<DriveFileBase64Payload>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsFetchDriveFileBase64',
      spreadsheetId,
      fileId: cleanId,
    },
    60000
  );
  driveFileBase64Cache.set(cleanId, data);
  return data;
}

/**
 * Edit metadata (RFP Date, Pay Type, Expected E-Banking, and/or line amounts) on an active RFP.
 */
export async function updateRfpMetadata(
  dbConfig: DatabaseConfig,
  group: RfpBatchGroup,
  updates: {
    rfpDate: string;
    payType: string;
    expectedEbanking: string;
    lineAmountsByRowIndex?: Record<number, string>;
  },
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<BillingWorkspaceSnapshot> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Editing an RFP requires Apps Script Bridge mode.');
  }
  const rfpHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const rfpDateSheet = formatIsoDateForSheet(updates.rfpDate) || group.rfpDate;
  const effectivePayType = updates.payType.trim() || group.payType || 'Cheque';
  const isEbanking =
    effectivePayType.toLowerCase().includes('ebanking') ||
    effectivePayType.toLowerCase().includes('e-banking');
  const effectiveEbanking = isEbanking ? updates.expectedEbanking.trim() : '';

  const batchUpdates = group.rows.map((r) => {
    const nextAmt = updates.lineAmountsByRowIndex?.[r.rowIndex];
    const fields: Array<{ aliases: string[]; value: string | number }> = [
      { aliases: ['RFP Date'], value: rfpDateSheet },
      { aliases: ['Pay Type', 'Payment Type'], value: effectivePayType },
    ];
    if (nextAmt !== undefined) {
      fields.push({ aliases: ['RFP Amount', 'Amount'], value: formatOptionalNumericForSheet(nextAmt) });
    }
    return {
      rowIndex: r.rowIndex,
      record: mapCanonicalFieldsToLiveHeaders(rfpHeaders, fields),
      recordKey: `${group.rfpNo} / ${r.accountNo}`,
      expectedKeyColumn: r.rfpNo ? 'RFP No' : '',
      expectedKeyValue: r.rfpNo || '',
      summary: `Edited RFP ${group.rfpNo} (${r.accountNo})`,
    };
  });

  const auditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement (Edit RFP)',
    actionType: 'UPDATE',
    recordKey: group.rfpNo,
    summary: `Updated RFP ${group.rfpNo} details (${effectivePayType}, ${rfpDateSheet})`,
  });

  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsBatchUpdateRows',
    spreadsheetId,
    sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
    updates: batchUpdates,
    auditMeta,
  });

  // Optimistic local snapshot patch (W2): update RFP metadata & line amounts in 0 ms without waiting for a 15s reload
  const rowIndexSet = new Set(group.rows.map((r) => r.rowIndex));
  const patchedRfpAll = snapshot.rfpAll.map((r) => {
    if (!rowIndexSet.has(r.rowIndex)) return r;
    const nextAmt = updates.lineAmountsByRowIndex?.[r.rowIndex];
    return {
      ...r,
      rfpDate: updates.rfpDate || r.rfpDate,
      payType: effectivePayType,
      expectedEbanking: effectiveEbanking,
      rfpAmount: nextAmt !== undefined ? nextAmt : r.rfpAmount,
    };
  });
  const patchedGroups = snapshot.rfpGroups.map((g) => {
    if (g.groupKey !== group.groupKey) return g;
    const nextRows = g.rows.map((r) => {
      const nextAmt = updates.lineAmountsByRowIndex?.[r.rowIndex];
      return {
        ...r,
        rfpDate: updates.rfpDate || r.rfpDate,
        payType: effectivePayType,
        expectedEbanking: effectiveEbanking,
        rfpAmount: nextAmt !== undefined ? nextAmt : r.rfpAmount,
      };
    });
    const nextTotal = nextRows.reduce((s, r) => s + (parseMoneyNumber(r.rfpAmount) ?? 0), 0);
    return {
      ...g,
      rfpDate: updates.rfpDate || g.rfpDate,
      payType: effectivePayType,
      expectedEbanking: effectiveEbanking,
      rows: nextRows,
      totalAmount: Number(nextTotal.toFixed(2)),
    };
  });
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, {
    ...snapshot,
    rfpAll: patchedRfpAll,
    rfpGroups: patchedGroups,
    loadedAt: new Date().toISOString(),
  });
}
export async function addSoasToExistingRfp(
  dbConfig: DatabaseConfig,
  group: RfpBatchGroup,
  lines: CreateRfpLineInput[],
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<{ addedCount: number }> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Adding SOAs to an RFP requires Apps Script Bridge mode.');
  }
  if (lines.length === 0) {
    throw new Error('Select at least one SOA to add.');
  }
  const rfpHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const opHeaders =
    snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);

  const isOnlineLiq = group.isOnlineLiquidation;
  const rfpCategory = isOnlineLiq ? 'Online Liquidation' : 'Regular';
  const rfpStatus =
    group.rows[0]?.rfpStatus || (isOnlineLiq ? 'For Liquidation (CV Pending)' : 'RFP Processing');
  const rfpDateSheet = formatIsoDateForSheet(group.rfpDate) || group.rfpDate;
  const cvDateSheet = formatIsoDateForSheet(group.cvDate) || group.cvDate || '';
  const paymentDateSheet = formatIsoDateForSheet(group.paymentDate) || group.paymentDate || '';

  const newRecords = lines.map((line) => {
    const yearNum = Number(normalizeYearValue(line.year));
    return mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
      { aliases: ['Request ID', 'SOA ID', 'SOA_ID'], value: line.soaId.trim() },
      { aliases: ['Account_No', 'Account No', 'AccountNo'], value: line.accountNo.trim() },
      {
        aliases: ['Year', 'Billing Year'],
        value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : line.year.trim(),
      },
      { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(line.month) },
      { aliases: ['Transaction Type'], value: line.transactionType.trim() || 'Bills' },
      { aliases: ['Account Status'], value: 'Active' },
      { aliases: ['Biller', 'Payee'], value: line.biller.trim() },
      { aliases: ['Site', 'Site Code'], value: line.site.trim() },
      { aliases: ['Developer', 'Company'], value: line.developer.trim() },
      { aliases: ['Type'], value: rfpCategory },
      { aliases: ['Submitted', 'Date Submitted'], value: formatIsoDateForSheet(line.submitted) },
      { aliases: ['Link', 'Drive Folder Link'], value: line.link.trim() },
      { aliases: ['Date From', 'From'], value: formatIsoDateForSheet(line.dateFrom) },
      { aliases: ['Date To', 'To'], value: formatIsoDateForSheet(line.dateTo) },
      { aliases: ['Due Date'], value: formatIsoDateForSheet(line.dueDate) },
      { aliases: ['Consumption'], value: line.consumption.trim() },
      { aliases: ['Pay Type', 'Payment Type'], value: group.payType || 'Cheque' },
      { aliases: ['RFP No', 'RFP ID'], value: group.rfpNo.trim() },
      { aliases: ['RFP Date'], value: rfpDateSheet },
      { aliases: ['RFP Amount', 'Amount'], value: formatOptionalNumericForSheet(line.amount) },
      { aliases: ['RFP Cancel'], value: '' },
      { aliases: ['RFP Status', 'Status'], value: rfpStatus },
      { aliases: ['CV Number', 'CV No'], value: group.cvNumber || '' },
      { aliases: ['CV Date'], value: cvDateSheet },
      { aliases: ['Payment Date'], value: paymentDateSheet },
    ]);
  });

  const opUpdates = lines
    .filter((l) => typeof l.onlinePaymentRowIndex === 'number' && l.onlinePaymentRowIndex >= 2)
    .map((l) => ({
      rowIndex: l.onlinePaymentRowIndex as number,
      record: buildOnlinePaymentPatchRecord({ status: `RFP Created (${group.rfpNo})` }, opHeaders),
      recordKey: l.soaId || l.accountNo,
      expectedKeyColumn: l.soaId ? 'SOA ID' : '',
      expectedKeyValue: l.soaId || '',
      summary: `Tagged Online_Payment ${l.soaId || l.accountNo} as RFP Created (${group.rfpNo})`,
    }));

  const auditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement (Add SOA to RFP)',
    actionType: 'CREATE',
    recordKey: group.rfpNo,
    summary: `Added ${lines.length} SOA(s) to RFP ${group.rfpNo}`,
  });

  const operations: Array<Record<string, unknown>> = [
    {
      op: 'batchAppend',
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      records: newRecords,
      headers: rfpHeaders,
      auditMeta,
    },
  ];
  if (opUpdates.length > 0) {
    operations.push({
      op: 'batchUpdate',
      sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
      updates: opUpdates,
      headers: opHeaders,
      auditMeta,
    });
  }

  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsMultiWrite',
    spreadsheetId,
    auditMeta,
    concurrencyGuard: {
      type: 'rfp_unique',
      rfpNo: group.rfpNo,
      developer: group.developer,
      allowExistingRfpNo: true,
      soaIds: lines.map((l) => l.soaId).filter(Boolean),
      onlineSoaIds: opUpdates.map((u) => u.expectedKeyValue).filter(Boolean),
    },
    operations,
  });

  invalidateBillingSnapshotCache();
  return { addedCount: lines.length };
}

/**
 * Remove a single SOA row from an active RFP without deleting it — preserves full audit history
 * by stamping `RFP No = "{oldRfpNo}-REMOVED"`, `RFP Status = "Removed from RFP"`, and `RFP Cancel`,
 * freeing the SOA back to Without RFP (and unlocking any linked Online_Payment row back to Paid).
 */
export async function removeSoaFromExistingRfp(
  dbConfig: DatabaseConfig,
  group: RfpBatchGroup,
  targetRow: RfpRecord,
  reason: string,
  snapshot: BillingWorkspaceSnapshot,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<void> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Removing an SOA from an RFP requires Apps Script Bridge mode.');
  }
  if (group.rows.length <= 1) {
    throw new Error('Cannot remove the last SOA in an RFP. Use Cancel RFP instead.');
  }

  const rfpHeaders =
    snapshot.rfpHeaders && snapshot.rfpHeaders.length > 0
      ? snapshot.rfpHeaders
      : Array.from(DEFAULT_RFP_HEADERS);
  const opHeaders =
    snapshot.onlinePaymentHeaders.length > 0
      ? snapshot.onlinePaymentHeaders
      : Array.from(DEFAULT_ONLINE_PAYMENT_HEADERS);

  const cleanReason = reason.trim();
  const removedTag = `${group.rfpNo.trim()}-REMOVED`;
  const removeStamp = `Removed from ${group.rfpNo.trim()} (${todayIsoDate()} by ${actorUsername})${
    cleanReason ? `: ${cleanReason}` : ''
  }`;

  const patch = mapCanonicalFieldsToLiveHeaders(rfpHeaders, [
    { aliases: ['RFP No', 'RFP ID'], value: removedTag },
    { aliases: ['RFP Status', 'Status'], value: 'Removed from RFP' },
    { aliases: ['RFP Cancel', 'Cancel'], value: removeStamp },
  ]);

  const rfpUpdate = {
    rowIndex: targetRow.rowIndex,
    record: patch,
    recordKey: `${group.rfpNo} / ${targetRow.accountNo}`,
    expectedKeyColumn: targetRow.rfpNo ? 'RFP No' : '',
    expectedKeyValue: targetRow.rfpNo || '',
    summary: removeStamp,
  };

  // Unlock matching Online_Payment row if this was an Online Liquidation RFP
  const matchedOp = (snapshot.onlinePaymentRows || []).find((op) => {
    if (isMovedToChequeStatus(op.status)) return false;
    if (
      targetRow.requestId &&
      op.soaId &&
      op.soaId.trim().toLowerCase() === targetRow.requestId.trim().toLowerCase()
    ) {
      return true;
    }
    return (
      normalizeAccountKey(op.accountNo) === normalizeAccountKey(targetRow.accountNo) &&
      normalizeMonthName(op.month).toLowerCase() === normalizeMonthName(targetRow.month).toLowerCase() &&
      normalizeYearValue(op.year) === normalizeYearValue(targetRow.year)
    );
  });

  const auditMeta = buildAuditMeta({
    actorUsername,
    moduleSource: 'RFP & CV Disbursement (Remove SOA from RFP)',
    actionType: 'UPDATE',
    recordKey: `${group.rfpNo} / ${targetRow.accountNo}`,
    summary: removeStamp,
  });

  const operations: Array<Record<string, unknown>> = [
    {
      op: 'batchUpdate',
      sheetName: OPERATIONAL_BILLING_TABS.RFP_REQUEST,
      updates: [rfpUpdate],
      auditMeta,
    },
  ];

  if (matchedOp) {
    operations.push({
      op: 'batchUpdate',
      sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
      updates: [
        {
          rowIndex: matchedOp.rowIndex,
          record: buildOnlinePaymentPatchRecord({ status: 'Paid' }, opHeaders),
          recordKey: matchedOp.soaId || matchedOp.accountNo,
          expectedKeyColumn: matchedOp.soaId ? 'SOA ID' : '',
          expectedKeyValue: matchedOp.soaId || '',
          summary: `Restored Online_Payment ${matchedOp.soaId || matchedOp.accountNo} to Paid after removal from ${group.rfpNo}`,
        },
      ],
      auditMeta,
    });
  }

  await appsScriptPost(dbConfig.appsScriptUrl, {
    action: 'opsMultiWrite',
    spreadsheetId,
    auditMeta,
    operations,
  });

  invalidateBillingSnapshotCache();
}

export function buildPrfOutboundFeedPayload(
  snapshot: BillingWorkspaceSnapshot,
  options?: { excludeMigratedToLive?: boolean }
): { rows: Array<Record<string, string>>; excludedMigratedCount: number } {
  const excludeMigrated = options?.excludeMigratedToLive !== false;

  const promotedHelperKeys = new Set<string>();
  const promotedSoaIds = new Set<string>();
  if (excludeMigrated) {
    for (const m of snapshot.migratedAll || []) {
      if (!m.isPromotedToLive) continue;
      const h = buildPrfHelperKey(m.month, m.year, m.accountNo).toLowerCase();
      if (h) promotedHelperKeys.add(h);
      const linkedAccs = snapshot.accountEquivalenceMap?.get(normalizeAccountKey(m.accountNo));
      if (linkedAccs) {
        for (const alt of linkedAccs) {
          const altH = buildPrfHelperKey(m.month, m.year, alt).toLowerCase();
          if (altH) promotedHelperKeys.add(altH);
        }
      }
      const soaMatch = (m.migrationNotes || '').match(/SOA\s+([A-Z0-9_-]+)/i);
      if (soaMatch && soaMatch[1]) {
        promotedSoaIds.add(soaMatch[1].trim().toLowerCase());
      }
    }
  }

  let excludedMigratedCount = 0;

  const soaById = new Map<string, SoaRecord>();
  for (const s of snapshot.soaAll || []) {
    if (s.soaId) soaById.set(s.soaId.trim().toLowerCase(), s);
  }
  const lookupByNormAcc = new Map<string, AccountLookupEntry>();
  for (const l of snapshot.accountLookups || []) {
    lookupByNormAcc.set(normalizeAccountKey(l.accountNo), l);
  }
  const activeRfpBySoaId = new Map<string, RfpRecord>();
  const activeRfpByHelper = new Map<string, RfpRecord>();
  for (const r of snapshot.rfpAll || []) {
    if (r.requestId) {
      const k = r.requestId.trim().toLowerCase();
      if (!activeRfpBySoaId.has(k) || !r.isCancelled) activeRfpBySoaId.set(k, r);
    }
    const h = buildPrfHelperKey(r.month, r.year, r.accountNo).toLowerCase();
    if (h && (!activeRfpByHelper.has(h) || !r.isCancelled)) activeRfpByHelper.set(h, r);
  }

  const out: Array<Record<string, string>> = [];
  const emittedOnlineHelpers = new Set<string>();
  const emittedActiveHelpers = new Set<string>();
  const emittedActiveSoaIds = new Set<string>();
  const emittedRfpKeys = new Set<string>();
  const movedToChequeSoaIds = new Set<string>();
  const movedToChequeHelpers = new Set<string>();

  // 1. Emit all active Online_Payment rows (excluding Moved to Cheque)
  for (const op of snapshot.onlinePaymentRows || []) {
    const soa = op.soaId ? soaById.get(op.soaId.trim().toLowerCase()) : undefined;
    const accNo = extractBaseAccountNo(op.accountNo || soa?.accountNo || '');
    const month = normalizeMonthName(op.month || soa?.month || '');
    const year = normalizeYearValue(op.year || soa?.year || '');
    const helper = buildPrfHelperKey(month, year, accNo);
    const helperLow = helper.toLowerCase();

    if (isMovedToChequeStatus(op.status)) {
      if (op.soaId) movedToChequeSoaIds.add(op.soaId.trim().toLowerCase());
      if (helperLow) movedToChequeHelpers.add(helperLow);
      continue;
    }
    if (!helper) continue;

    if (
      excludeMigrated &&
      (promotedHelperKeys.has(helperLow) ||
        (op.soaId && promotedSoaIds.has(op.soaId.trim().toLowerCase())))
    ) {
      excludedMigratedCount++;
      emittedOnlineHelpers.add(helperLow);
      emittedActiveHelpers.add(helperLow);
      if (op.soaId) emittedActiveSoaIds.add(op.soaId.trim().toLowerCase());
      continue;
    }

    const rfp =
      (op.soaId ? activeRfpBySoaId.get(op.soaId.trim().toLowerCase()) : undefined) ||
      activeRfpByHelper.get(helperLow);
    const lookup = lookupByNormAcc.get(normalizeAccountKey(accNo));
    const dev = (rfp?.developer || op.developer || soa?.developer || lookup?.developer || '').trim().toUpperCase();
    const rfpNo = (rfp?.rfpNo || '').trim();
    const isCancelled = Boolean(rfp?.isCancelled);
    const cvHelper = rfpNo && dev ? buildPrfRfpKey(dev, rfpNo) : '';

    emittedOnlineHelpers.add(helperLow);
    emittedActiveHelpers.add(helperLow);
    if (op.soaId) emittedActiveSoaIds.add(op.soaId.trim().toLowerCase());
    if (rfpNo) {
      emittedRfpKeys.add(`${helperLow}|${rfpNo.toLowerCase()}`);
    }

    out.push({
      'Account Number': accNo,
      Year: year,
      Month: month,
      Helper: helper,
      'Account Status': lookup?.status || 'ACTIVE',
      Site: rfp?.site || soa?.site || lookup?.site || '',
      Developer: dev,
      Type: lookup?.group || rfp?.transactionType || soa?.type || 'Company Use Electricity',
      'Date Submitted': formatIsoDateForSheet(soa?.dateSubmitted || rfp?.submitted || ''),
      Link: op.link || soa?.link || rfp?.link || '',
      View: 'FALSE',
      'Date From': formatIsoDateForSheet(soa?.from || rfp?.dateFrom || ''),
      'Date To': formatIsoDateForSheet(soa?.to || rfp?.dateTo || ''),
      'Due Date': formatIsoDateForSheet(op.dueDate || soa?.dueDate || rfp?.dueDate || ''),
      Consumption: soa?.consumption || rfp?.consumption || '',
      'Pay Type': 'PRF',
      'RFP No': rfpNo,
      'RFP Date': formatIsoDateForSheet(rfp?.rfpDate || ''),
      'RFP Amount': (rfp && !isCancelled ? rfp.rfpAmount : '') || op.totalDue || soa?.totalDue || '',
      'RFP Status': isCancelled ? 'CANCELLED' : rfp?.rfpStatus || '',
      'RFP Cancel': isCancelled ? 'Cancel' : '',
      'CV Helper': cvHelper,
      'CV Date': formatIsoDateForSheet(rfp?.cvDate || ''),
      'Payment Date': formatIsoDateForSheet(rfp?.paymentDate || ''),
      'Expected PRF Replenish': rfp?.rfpDate
        ? formatIsoDateForSheet(addBusinessDaysIso(rfp.rfpDate, 4))
        : '',
      Duplicate_Checker: '',
    });
  }

  // 2. Include ALL RFP_Request rows (both Online/PRF and Regular/Cheque) not already emitted from Online_Payment.
  //    Cheque / Check / Regular RFPs are emitted with Pay Type = 'Regular' (matching PRF Schedule!IR_RFPReq convention, never 'Cheque'),
  //    while Online / E-Banking / PRF RFPs are emitted with Pay Type = 'PRF'.
  //    Sort active RFPs ahead of cancelled RFPs and dedupe by (Helper + RFP No) so a cancelled RFP never shadows its active replacement.
  const orderedRfps = [...(snapshot.rfpAll || [])].sort((a, b) => {
    if (a.isCancelled !== b.isCancelled) return a.isCancelled ? 1 : -1;
    return a.rowIndex - b.rowIndex;
  });

  for (const rfp of orderedRfps) {
    const soa = rfp.requestId ? soaById.get(rfp.requestId.trim().toLowerCase()) : undefined;
    const accNo = extractBaseAccountNo(rfp.accountNo || soa?.accountNo || '');
    const month = normalizeMonthName(rfp.month || soa?.month || '');
    const year = normalizeYearValue(rfp.year || soa?.year || '');
    const helper = buildPrfHelperKey(month, year, accNo);
    if (!helper) continue;

    const helperLow = helper.toLowerCase();
    const rfpNoClean = (rfp.rfpNo || '').trim();
    const rfpDedupKey = `${helperLow}|${rfpNoClean.toLowerCase()}`;

    if (rfpNoClean) {
      if (emittedRfpKeys.has(rfpDedupKey)) continue;
    } else if (emittedOnlineHelpers.has(helperLow)) {
      continue;
    }

    if (
      excludeMigrated &&
      (promotedHelperKeys.has(helperLow) ||
        (rfp.requestId && promotedSoaIds.has(rfp.requestId.trim().toLowerCase())))
    ) {
      if (!emittedOnlineHelpers.has(helperLow)) {
        excludedMigratedCount++;
      }
      emittedRfpKeys.add(rfpDedupKey);
      if (!rfp.isCancelled) {
        emittedActiveHelpers.add(helperLow);
        if (rfp.requestId) emittedActiveSoaIds.add(rfp.requestId.trim().toLowerCase());
      }
      continue;
    }

    emittedRfpKeys.add(rfpDedupKey);
    if (!rfp.isCancelled) {
      emittedActiveHelpers.add(helperLow);
      if (rfp.requestId) emittedActiveSoaIds.add(rfp.requestId.trim().toLowerCase());
    }

    const lookup = lookupByNormAcc.get(normalizeAccountKey(accNo));
    const dev = (rfp.developer || soa?.developer || lookup?.developer || '').trim().toUpperCase();
    const cvHelper = rfpNoClean && dev ? buildPrfRfpKey(dev, rfpNoClean) : '';
    const ptLow = (rfp.payType || '').trim().toLowerCase();
    const isAdvRfp =
      ptLow === 'advance' || (rfp.rfpNo || '').trim().toUpperCase().endsWith('-ADV');
    const isRegularOutbound =
      isAdvRfp ||
      ptLow.includes('cheque') ||
      ptLow.includes('check') ||
      ptLow === 'regular' ||
      (!rfp.isOnlineLiquidation &&
        !ptLow.includes('prf') &&
        !ptLow.includes('online') &&
        !ptLow.includes('bank') &&
        !ptLow.includes('gcash'));
    const outboundPayType = isRegularOutbound ? 'Regular' : 'PRF';

    out.push({
      'Account Number': accNo,
      Year: year,
      Month: month,
      Helper: helper,
      'Account Status': lookup?.status || rfp.accountStatus || 'ACTIVE',
      Site: rfp.site || soa?.site || lookup?.site || '',
      Developer: dev,
      Type: lookup?.group || rfp.transactionType || soa?.type || 'Company Use Electricity',
      'Date Submitted': formatIsoDateForSheet(rfp.submitted || soa?.dateSubmitted || ''),
      Link: rfp.link || soa?.link || '',
      View: 'FALSE',
      'Date From': formatIsoDateForSheet(rfp.dateFrom || soa?.from || ''),
      'Date To': formatIsoDateForSheet(rfp.dateTo || soa?.to || ''),
      'Due Date': formatIsoDateForSheet(rfp.dueDate || soa?.dueDate || ''),
      Consumption: rfp.consumption || soa?.consumption || '',
      'Pay Type': outboundPayType,
      'RFP No': rfpNoClean,
      'RFP Date': formatIsoDateForSheet(rfp.rfpDate || ''),
      'RFP Amount': rfp.rfpAmount || soa?.totalDue || '',
      'RFP Status': rfp.isCancelled ? 'CANCELLED' : rfp.rfpStatus || '',
      'RFP Cancel': rfp.isCancelled ? 'Cancel' : '',
      'CV Helper': cvHelper,
      'CV Date': formatIsoDateForSheet(rfp.cvDate || ''),
      'Payment Date': formatIsoDateForSheet(rfp.paymentDate || ''),
      'Expected PRF Replenish':
        !isRegularOutbound && rfp.rfpDate
          ? formatIsoDateForSheet(addBusinessDaysIso(rfp.rfpDate, 4))
          : '',
      Duplicate_Checker: '',
    });
  }

  // 3. Emit all active un-RFP'd Cheque SOAs immediately upon SOA encoding (Pay Type = 'Regular', blank RFP No).
  //    When a Regular Cheque RFP is later created for the same Helper, Code.gs syncPrfOutboundFeed_ upgrades this
  //    exact row in place from blank RFP No -> filled RFP No without shifting rows or creating duplicates.
  const orderedUnrfpSoas = [...(snapshot.soaAll || [])].sort((a, b) => {
    const aIsBill = (a.type || '').trim().toLowerCase() === 'bills' ? 0 : 1;
    const bIsBill = (b.type || '').trim().toLowerCase() === 'bills' ? 0 : 1;
    if (aIsBill !== bIsBill) return aIsBill - bIsBill;
    return a.rowIndex - b.rowIndex;
  });

  for (const soa of orderedUnrfpSoas) {
    if (soa.isCancelled || !soa.requiresDisbursement) continue;
    if (soa.isInOnlinePayment || soa.hasRfp) continue;
    const soaIdLow = (soa.soaId || '').trim().toLowerCase();
    if (soaIdLow && emittedActiveSoaIds.has(soaIdLow)) continue;

    const accNo = extractBaseAccountNo(soa.accountNo || '');
    const month = normalizeMonthName(soa.month || '');
    const year = normalizeYearValue(soa.year || '');
    const helper = buildPrfHelperKey(month, year, accNo);
    if (!helper) continue;

    const helperLow = helper.toLowerCase();
    if (emittedActiveHelpers.has(helperLow)) continue;

    const lookup = lookupByNormAcc.get(normalizeAccountKey(accNo));
    const resolvedRecommendedPayType =
      soa.recommendedPayType ||
      lookupRecommendedPayMethod(soa.payee || lookup?.payee || '', snapshot.recommendedPayMethodMap);
    const recPtLow = (resolvedRecommendedPayType || '').trim().toLowerCase();
    const isMovedToCheque =
      isMovedToChequeStatus(soa.onlinePaymentStatus || '') ||
      (soaIdLow ? movedToChequeSoaIds.has(soaIdLow) : false) ||
      movedToChequeHelpers.has(helperLow);
    const isChequeSoa =
      isMovedToCheque ||
      recPtLow.includes('cheque') ||
      recPtLow.includes('check') ||
      recPtLow === 'regular';
    if (!isChequeSoa) continue;

    if (
      excludeMigrated &&
      (promotedHelperKeys.has(helperLow) || (soaIdLow && promotedSoaIds.has(soaIdLow)))
    ) {
      excludedMigratedCount++;
      emittedActiveHelpers.add(helperLow);
      if (soaIdLow) emittedActiveSoaIds.add(soaIdLow);
      continue;
    }

    emittedActiveHelpers.add(helperLow);
    if (soaIdLow) emittedActiveSoaIds.add(soaIdLow);

    const dev = (soa.developer || lookup?.developer || '').trim().toUpperCase();

    out.push({
      'Account Number': accNo,
      Year: year,
      Month: month,
      Helper: helper,
      'Account Status': lookup?.status || 'ACTIVE',
      Site: soa.site || lookup?.site || '',
      Developer: dev,
      Type: lookup?.group || soa.type || 'Company Use Electricity',
      'Date Submitted': formatIsoDateForSheet(soa.dateSubmitted || ''),
      Link: soa.link || '',
      View: 'FALSE',
      'Date From': formatIsoDateForSheet(soa.from || ''),
      'Date To': formatIsoDateForSheet(soa.to || ''),
      'Due Date': formatIsoDateForSheet(soa.dueDate || ''),
      Consumption: soa.consumption || '',
      'Pay Type': 'Regular',
      'RFP No': '',
      'RFP Date': '',
      'RFP Amount': soa.totalDue || soa.currentDue || '',
      'RFP Status': '',
      'RFP Cancel': '',
      'CV Helper': '',
      'CV Date': '',
      'Payment Date': '',
      'Expected PRF Replenish': '',
      Duplicate_Checker: '',
    });
  }

  return { rows: out, excludedMigratedCount };
}

export function buildPrfOutboundFeedRows(
  snapshot: BillingWorkspaceSnapshot,
  options?: { excludeMigratedToLive?: boolean }
): Array<Record<string, string>> {
  return buildPrfOutboundFeedPayload(snapshot, options).rows;
}

/**
 * Two-Level RFP & Liquidation Verification:
 *   Level 1: Verifies every (AccountNo [AccntID-aware], Month, Year) line in the RFP was paid online.
 *   Level 2: Verifies Sum(Online Paid Principal + Tx/Transfer Fees) matches RFP Total per Developer-RFPNo.
 *   Also handles independent Replenishment-before-CV status & RFP Cancellation Unwind alerts.
 */
export function evaluateTwoLevelRfpVerification(
  group: RfpBatchGroup,
  snapshot: BillingWorkspaceSnapshot,
  inbound: PrfInboundBridgeSnapshot | null
): TwoLevelRfpCheckResult {
  const dev = (group.developer || '').trim().toUpperCase();
  const rfpKey = buildPrfRfpKey(dev, group.rfpNo);

  // Index external paid rows by normalized Month_Year_AccountNo (and also AccntID-linked equivalents)
  const paidByNormHelper = new Map<string, PrfInboundPaidRow>();
  if (inbound) {
    for (const pr of inbound.paidRows) {
      const m = normalizeMonthName(pr.month);
      const y = normalizeYearValue(pr.year);
      const accNorm = normalizeAccountKey(pr.accountNo);
      if (m && y && accNorm) {
        const key = `${m.toLowerCase()}|${y}|${accNorm}`;
        if (!paidByNormHelper.has(key) || pr.paymentDate) {
          paidByNormHelper.set(key, pr);
        }
      }
    }
  }

  const lines: TwoLevelRfpCheckLine[] = [];
  let rfpTotalAmount = 0;
  let onlinePaidPrincipal = 0;
  let onlinePaidFees = 0;
  let unpaidLinesCount = 0;

  for (const row of group.rows) {
    const accNo = extractBaseAccountNo(row.accountNo);
    const m = normalizeMonthName(row.month);
    const y = normalizeYearValue(row.year);
    const helperKey = buildPrfHelperKey(m, y, accNo);
    const rfpAmt = parseMoneyNumber(row.rfpAmount) ?? 0;
    rfpTotalAmount += rfpAmt;

    // AccntID-aware lookup across linked account numbers
    const accNorm = normalizeAccountKey(accNo);
    const linkedNorms =
      (accNorm && snapshot.accountEquivalenceMap?.get(accNorm)) ||
      (accNorm ? new Set<string>([accNorm]) : new Set<string>());
    let matched: PrfInboundPaidRow | null = null;
    for (const nk of linkedNorms) {
      const hit = paidByNormHelper.get(`${m.toLowerCase()}|${y}|${nk}`);
      if (hit) {
        matched = hit;
        break;
      }
    }

    const isPaidOnline = Boolean(matched && matched.paymentDate.trim());
    if (!isPaidOnline) unpaidLinesCount += 1;

    const paidPrincipal = matched ? parseMoneyNumber(matched.amount) ?? 0 : 0;
    const txFee = matched ? parseMoneyNumber(matched.transactionFee) ?? 0 : 0;
    const trFee = matched ? parseMoneyNumber(matched.transferFees) ?? 0 : 0;
    const paidFees = txFee + trFee;

    onlinePaidPrincipal += paidPrincipal;
    onlinePaidFees += paidFees;

    lines.push({
      accountNo: accNo,
      month: m,
      year: y,
      helperKey,
      rfpAmount: rfpAmt,
      matchedPaidRow: matched,
      onlinePaidPrincipal: paidPrincipal,
      onlinePaidFees: paidFees,
      isPaidOnline,
      lineVariance: Number((rfpAmt - (paidPrincipal + paidFees)).toFixed(2)),
    });
  }

  const varianceAmount = Number((rfpTotalAmount - (onlinePaidPrincipal + onlinePaidFees)).toFixed(2));
  const checkStatus: TwoLevelRfpCheckResult['checkStatus'] = group.isCancelled
    ? 'CANCELLED'
    : unpaidLinesCount > 0
    ? 'UNPAID_LINE'
    : Math.abs(varianceAmount) >= 0.01
    ? 'VARIANCE'
    : 'VERIFIED';

  const externalLiquidation =
    inbound?.liquidationRows.find((l) => l.rfpKey.trim().toUpperCase() === rfpKey.toUpperCase()) ||
    null;
  const portalReplenishment =
    snapshot.onlineReplenishmentRows.find(
      (r) => r.rfpKey.trim().toUpperCase() === rfpKey.toUpperCase()
    ) || null;

  const effectiveDateReplenished =
    portalReplenishment?.dateReplenished ||
    parseSheetDateToIso(externalLiquidation?.dateReceived || '') ||
    '';
  const effectiveExpectedDate =
    portalReplenishment?.expectedDate ||
    parseSheetDateToIso(externalLiquidation?.expectedDate || '') ||
    addBusinessDaysIso(group.rfpDate, 4) ||
    '';

  let effectiveReplenishmentStatus: TwoLevelRfpCheckResult['effectiveReplenishmentStatus'] =
    'For Replenishment';
  if (group.isCancelled) {
    effectiveReplenishmentStatus = effectiveDateReplenished
      ? 'Alert (Cancelled After Replenished)'
      : 'Cancelled (RFP Voided)';
  } else if (effectiveDateReplenished || portalReplenishment?.replenishmentStatus === 'Replenished') {
    effectiveReplenishmentStatus = 'Replenished';
  }

  const cvReleased = Boolean(group.cvNumber || group.cvDate);

  return {
    rfpKey,
    developer: dev,
    rfpNo: group.rfpNo,
    rfpDate: group.rfpDate,
    isCancelled: group.isCancelled,
    cvReleased,
    cvNo: group.cvNumber || '',
    cvDate: group.cvDate || '',
    lines,
    unpaidLinesCount,
    rfpTotalAmount: Number(rfpTotalAmount.toFixed(2)),
    onlinePaidPrincipal: Number(onlinePaidPrincipal.toFixed(2)),
    onlinePaidFees: Number(onlinePaidFees.toFixed(2)),
    varianceAmount,
    checkStatus,
    externalLiquidation,
    portalReplenishment,
    effectiveReplenishmentStatus,
    effectiveDateReplenished,
    effectiveExpectedDate,
  };
}

export async function fetchPrfInboundBridge(
  dbConfig: DatabaseConfig
): Promise<PrfInboundBridgeSnapshot> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Reading external PRF Schedule requires the deployed Apps Script URL (v2.9.0+).');
  }
  return appsScriptPost<PrfInboundBridgeSnapshot>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsReadPrfInboundBridge',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    },
    90000
  );
}

const PRF_OUTBOUND_EXCLUDE_MIGRATED_KEY = 'ubpp_prf_outbound_exclude_migrated_v1';
const PRF_OUTBOUND_PREF_EVENT = 'ubpp-prf-outbound-pref-changed';
const PRF_OUTBOUND_STATUS_EVENT = 'ubpp-prf-outbound-status-changed';

export interface PrfOutboundSyncStatus {
  state: 'idle' | 'syncing' | 'ok' | 'warning' | 'error';
  trigger: 'auto' | 'manual';
  rowCount: number;
  excludedMigratedCount: number;
  excludeMigratedToLive: boolean;
  syncedAt: string;
  message: string;
}

let lastPrfOutboundSyncStatus: PrfOutboundSyncStatus = {
  state: 'idle',
  trigger: 'auto',
  rowCount: 0,
  excludedMigratedCount: 0,
  excludeMigratedToLive: true,
  syncedAt: '',
  message: '',
};

function emitPrfOutboundSyncStatus(next: PrfOutboundSyncStatus): void {
  lastPrfOutboundSyncStatus = next;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(PRF_OUTBOUND_STATUS_EVENT, { detail: next }));
  }
}

export function getLastPrfOutboundSyncStatus(): PrfOutboundSyncStatus {
  return lastPrfOutboundSyncStatus;
}

export function subscribePrfOutboundSyncStatus(
  listener: (status: PrfOutboundSyncStatus) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => listener(lastPrfOutboundSyncStatus);
  window.addEventListener(PRF_OUTBOUND_STATUS_EVENT, handler);
  return () => window.removeEventListener(PRF_OUTBOUND_STATUS_EVENT, handler);
}

export function getPrfOutboundExcludeMigratedPref(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = window.localStorage.getItem(PRF_OUTBOUND_EXCLUDE_MIGRATED_KEY);
    if (raw === 'false') return false;
    if (raw === 'true') return true;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function setPrfOutboundExcludeMigratedPref(excludeMigrated: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      PRF_OUTBOUND_EXCLUDE_MIGRATED_KEY,
      excludeMigrated ? 'true' : 'false'
    );
    window.dispatchEvent(new CustomEvent(PRF_OUTBOUND_PREF_EVENT, { detail: excludeMigrated }));
  } catch {
    // ignore storage errors
  }
}

export function subscribePrfOutboundExcludeMigratedPref(
  listener: (excludeMigrated: boolean) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => listener(getPrfOutboundExcludeMigratedPref());
  window.addEventListener(PRF_OUTBOUND_PREF_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(PRF_OUTBOUND_PREF_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

function isRetryableOutboundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /another user is saving|timed out|failed to fetch|networkerror|load failed|http 429|http 50\d/i.test(
    msg
  );
}

export async function syncPrfOutboundFeed(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  actor?: { username?: string; role?: string },
  options?: { excludeMigratedToLive?: boolean; trigger?: 'auto' | 'manual'; finalSyncAndFreeze?: boolean }
): Promise<{
  synced: boolean;
  sheetName: string;
  rowCount: number;
  appendedCount?: number;
  updatedCount?: number;
  unchangedCount?: number;
  skippedNewCount?: number;
  retiredCount?: number;
  updateOnlyMode?: boolean;
  finalSyncAndFreeze?: boolean;
  freezeState?: OutboundFreezeInfo;
  excludedMigratedCount: number;
  syncedAt: string;
}> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Syncing PRF_Outbound_Feed requires the deployed Apps Script URL (v2.9.0+).');
  }
  const trigger = options?.trigger || 'manual';
  const finalSyncAndFreeze = Boolean(options?.finalSyncAndFreeze);
  const excludeMigrated =
    options?.excludeMigratedToLive !== undefined
      ? options.excludeMigratedToLive
      : getPrfOutboundExcludeMigratedPref();

  const { rows, excludedMigratedCount } = buildPrfOutboundFeedPayload(snapshot, {
    excludeMigratedToLive: excludeMigrated,
  });

  emitPrfOutboundSyncStatus({
    state: 'syncing',
    trigger,
    rowCount: rows.length,
    excludedMigratedCount,
    excludeMigratedToLive: excludeMigrated,
    syncedAt: lastPrfOutboundSyncStatus.syncedAt,
    message: finalSyncAndFreeze
      ? `Running 1 final sync & locking PRF_Outbound_Feed (${rows.length} row(s))…`
      : `${trigger === 'auto' ? 'Auto-syncing' : 'Syncing'} ${rows.length} row(s) to PRF_Outbound_Feed…`,
  });

  const maxAttempts = 3;
  let lastErr: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await appsScriptPost<{
        synced: boolean;
        sheetName: string;
        rowCount: number;
        appendedCount?: number;
        updatedCount?: number;
        unchangedCount?: number;
        skippedNewCount?: number;
        retiredCount?: number;
        updateOnlyMode?: boolean;
        finalSyncAndFreeze?: boolean;
        freezeState?: OutboundFreezeInfo;
        syncedAt: string;
      }>(
        dbConfig.appsScriptUrl,
        {
          action: 'opsSyncPrfOutboundFeed',
          spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          rows,
          finalSyncAndFreeze,
          actorUsername: actor?.username || 'user',
          auditMeta: buildAuditMeta({
            actorUsername: actor?.username || 'user',
            actorRole: actor?.role || '',
            moduleSource: finalSyncAndFreeze
              ? 'PRF Outbound Final Sync & Freeze'
              : trigger === 'auto'
              ? 'PRF Outbound Compatibility Feed (Auto)'
              : 'PRF Outbound Compatibility Feed',
          }),
        },
        90000
      );

      const isZeroDueToFilter = res.rowCount === 0 && excludedMigratedCount > 0;
      const statusMsg = isZeroDueToFilter
        ? `Wrote 0 rows to ${res.sheetName} because all ${excludedMigratedCount} active row(s) are promoted 2026 bills excluded by "Fresh 2027 Only". Uncheck "Fresh 2027 Only" to include them.`
        : res.finalSyncAndFreeze
        ? `Final sync & locked ${res.sheetName}: ${res.appendedCount ?? 0} appended, ${res.updatedCount ?? 0} updated. Now in Update-Only mode (no new SOAs will be added).`
        : res.updateOnlyMode
        ? `Update-Only (${res.sheetName}): ${res.updatedCount ?? 0} updated, ${res.unchangedCount ?? 0} unchanged${
            (res.skippedNewCount ?? 0) > 0 ? `, ${res.skippedNewCount} new SOA(s) skipped (frozen)` : ''
          }.`
        : `${trigger === 'auto' ? 'Auto-synced' : 'Synced'} ${res.rowCount} row(s) to ${res.sheetName}${
            excludedMigratedCount > 0
              ? ` (${excludedMigratedCount} promoted 2026 row(s) excluded)`
              : ''
          }.`;

      emitPrfOutboundSyncStatus({
        state: isZeroDueToFilter ? 'warning' : 'ok',
        trigger,
        rowCount: res.rowCount,
        excludedMigratedCount,
        excludeMigratedToLive: excludeMigrated,
        syncedAt: res.syncedAt || new Date().toISOString(),
        message: statusMsg,
      });

      return { ...res, excludedMigratedCount };
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isRetryableOutboundError(err)) {
        await new Promise((resolve) => window.setTimeout(resolve, attempt * 1400));
        continue;
      }
      break;
    }
  }

  const errMsg =
    lastErr instanceof Error ? lastErr.message : 'Failed to sync PRF_Outbound_Feed.';
  emitPrfOutboundSyncStatus({
    state: 'error',
    trigger,
    rowCount: 0,
    excludedMigratedCount,
    excludeMigratedToLive: excludeMigrated,
    syncedAt: new Date().toISOString(),
    message: `${trigger === 'auto' ? 'Auto-sync' : 'Sync'} failed: ${errMsg}`,
  });
  throw lastErr instanceof Error ? lastErr : new Error(errMsg);
}

interface QueuedOutboundSyncJob {
  dbConfig: DatabaseConfig;
  snapshot: BillingWorkspaceSnapshot;
  actor?: { username?: string; role?: string };
}

let activeAutoOutboundPromise: Promise<boolean> | null = null;
let pendingAutoOutboundJob: QueuedOutboundSyncJob | null = null;

async function drainAutoOutboundQueue(): Promise<boolean> {
  let lastSucceeded = true;
  while (pendingAutoOutboundJob) {
    const job = pendingAutoOutboundJob;
    pendingAutoOutboundJob = null;

    // 1. Internal Outbound (PRF_Outbound_Feed inside Utility Bill V2027) — kept active until Submission formula switches
    if (getInternalOutboundEnabledPref()) {
      try {
        await syncPrfOutboundFeed(job.dbConfig, job.snapshot, job.actor, {
          excludeMigratedToLive: getPrfOutboundExcludeMigratedPref(),
          trigger: 'auto',
        });
      } catch (err) {
        lastSucceeded = false;
        console.warn('[PRF_Outbound_Feed] Background internal auto-sync failed:', err);
      }
    }

    // 2. External Outbound (1yUbh3...NUA!Request_Status_Feed) — ultra-lean 14-col live status feed for Submission System
    if (getExternalOutboundEnabledPref()) {
      try {
        await syncExternalOutboundFeed(job.dbConfig, job.snapshot, job.actor, {
          trigger: 'auto',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        // Gracefully ignore if Code.gs v2.16.0 hasn't been republished yet so primary writes stay silent
        if (!msg.includes('Unsupported operational action')) {
          console.warn('[External Outbound] Background external auto-sync failed:', err);
        }
      }
    }
  }
  return lastSucceeded;
}

/**
 * Serialized, auto-retrying background sync for PRF_Outbound_Feed.
 * Uses the user's shared "Fresh 2027 Only" preference, coalesces rapid mutations,
 * retries on ScriptLock/network contention, and publishes status/errors to the UI bus.
 * Never throws so primary Online Pay / RFP / CV / OR writes are never blocked.
 */
export function autoSyncPrfOutboundFeedSilent(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot | null | undefined,
  actor?: { username?: string; role?: string }
): Promise<boolean> {
  if (!dbConfig.appsScriptUrl || !snapshot) return Promise.resolve(false);
  pendingAutoOutboundJob = { dbConfig, snapshot, actor };
  if (!activeAutoOutboundPromise) {
    activeAutoOutboundPromise = drainAutoOutboundQueue().finally(() => {
      activeAutoOutboundPromise = null;
    });
  }
  return activeAutoOutboundPromise;
}

export function isMigratedSoaId(id?: string): boolean {
  return /^MIG-/i.test((id || '').trim());
}

export interface OldDbCloseoutItem {
  migrated: MigratedBillRecord;
  isClosedInOldDb: boolean;
  isCompletedTransaction: boolean;
  liveSoa: SoaRecord | null;
  liveOnline: OnlinePaymentRecord | null;
  liveRfp: RfpRecord | null;
  /** All cancelled live RFP rows linked to this promoted migrated bill (preserved even after transfer/replacement). */
  cancelledRfps: RfpRecord[];
  /** True if any live RFP linked to this promoted row was cancelled (whether replaced or not). */
  hasCancelledRfp: boolean;
  /** Distinct cancelled RFP number(s) linked to this promoted row. */
  cancelledRfpNos: string[];
  /** Latest cancellation stamp/reason from cancelled live RFP(s). */
  cancelStamp: string;
  liveCvOrs: CvOrRecord[];
  liveReplenishment: OnlineReplenishmentRecord | null;
  liveStage: string;
  changedFields: string[];
  hasNewChanges: boolean;
}

/**
 * Builds the dedicated Old DB Closeout checklist: every promoted row from `Migrated_Bills_2026`
 * (`Migrated_To_Live` or `Closed_In_Old_DB`) matched against live 2027 `SOA`, `Online_Payment`,
 * `RFP_Request`, `CV_OR`, and `Online_Replenishment`, listing exact fields changed in 2027 so
 * the user can easily locate and update the old `POWER WATER BILLS` workbook.
 */
export function buildOldDbCloseoutRows(snapshot: BillingWorkspaceSnapshot): OldDbCloseoutItem[] {
  const promoted = (snapshot.migratedAll || []).filter((m) => m.isPromotedToLive);
  if (promoted.length === 0) return [];

  const soaById = new Map<string, SoaRecord>();
  const soaByKey = new Map<string, SoaRecord>();
  for (const s of snapshot.soaAll || []) {
    if (s.soaId) soaById.set(s.soaId.trim().toLowerCase(), s);
    const k = buildPrfHelperKey(s.month, s.year, s.accountNo).toLowerCase();
    if (k && (!soaByKey.has(k) || !s.isCancelled)) soaByKey.set(k, s);
  }

  const onlineBySoaId = new Map<string, OnlinePaymentRecord>();
  const onlineByKey = new Map<string, OnlinePaymentRecord>();
  for (const op of snapshot.onlinePaymentRows || []) {
    if (op.soaId) onlineBySoaId.set(op.soaId.trim().toLowerCase(), op);
    const k = buildPrfHelperKey(op.month, op.year, op.accountNo).toLowerCase();
    if (k) onlineByKey.set(k, op);
  }

  const rfpBySoaId = new Map<string, RfpRecord>();
  const rfpByKey = new Map<string, RfpRecord>();
  const cancelledRfpsBySoaId = new Map<string, RfpRecord[]>();
  const cancelledRfpsByKey = new Map<string, RfpRecord[]>();
  for (const r of snapshot.rfpAll || []) {
    const idKey = r.requestId ? r.requestId.trim().toLowerCase() : '';
    const hKey = buildPrfHelperKey(r.month, r.year, r.accountNo).toLowerCase();
    if (idKey && (!rfpBySoaId.has(idKey) || !r.isCancelled)) {
      rfpBySoaId.set(idKey, r);
    }
    if (hKey && (!rfpByKey.has(hKey) || !r.isCancelled)) {
      rfpByKey.set(hKey, r);
    }
    if (r.isCancelled) {
      if (idKey) {
        const arr = cancelledRfpsBySoaId.get(idKey) || [];
        arr.push(r);
        cancelledRfpsBySoaId.set(idKey, arr);
      }
      if (hKey) {
        const arr = cancelledRfpsByKey.get(hKey) || [];
        arr.push(r);
        cancelledRfpsByKey.set(hKey, arr);
      }
    }
  }

  const cvOrByRfpKey = new Map<string, CvOrRecord[]>();
  for (const c of snapshot.cvOrAll || []) {
    const k = buildPrfRfpKey(c.developer, c.rfpNo).toLowerCase();
    if (!k) continue;
    const arr = cvOrByRfpKey.get(k) || [];
    arr.push(c);
    cvOrByRfpKey.set(k, arr);
  }

  const repByRfpKey = new Map<string, OnlineReplenishmentRecord>();
  for (const rep of snapshot.onlineReplenishmentRows || []) {
    if (rep.rfpKey) repByRfpKey.set(rep.rfpKey.trim().toLowerCase(), rep);
  }

  const norm = (v?: string) => (v || '').trim().toLowerCase();

  return promoted.map((m) => {
    const isClosedInOldDb = /closed_in_old_db/i.test(m.migrationStatus || '');
    const helperKey = buildPrfHelperKey(m.month, m.year, m.accountNo).toLowerCase();
    const soaMatch = (m.migrationNotes || '').match(/SOA\s+([A-Z0-9_-]+)/i);
    const stampedSoaId = soaMatch && soaMatch[1] ? soaMatch[1].trim().toLowerCase() : '';

    const liveSoa =
      (stampedSoaId ? soaById.get(stampedSoaId) : undefined) ||
      (helperKey ? soaByKey.get(helperKey) : undefined) ||
      null;
    const liveOnline =
      (liveSoa?.soaId ? onlineBySoaId.get(liveSoa.soaId.trim().toLowerCase()) : undefined) ||
      (helperKey ? onlineByKey.get(helperKey) : undefined) ||
      null;
    const liveRfp =
      (liveSoa?.soaId ? rfpBySoaId.get(liveSoa.soaId.trim().toLowerCase()) : undefined) ||
      (helperKey ? rfpByKey.get(helperKey) : undefined) ||
      null;

    // Collect ALL cancelled live RFP rows linked to this promoted bill (deduped by rowIndex)
    const cancelledByRow = new Map<number, RfpRecord>();
    const soaLookupKey = liveSoa?.soaId ? liveSoa.soaId.trim().toLowerCase() : stampedSoaId;
    if (soaLookupKey) {
      for (const cr of cancelledRfpsBySoaId.get(soaLookupKey) || []) {
        cancelledByRow.set(cr.rowIndex, cr);
      }
    }
    if (helperKey) {
      for (const cr of cancelledRfpsByKey.get(helperKey) || []) {
        cancelledByRow.set(cr.rowIndex, cr);
      }
    }
    const cancelledRfps = Array.from(cancelledByRow.values()).sort(
      (a, b) => a.rowIndex - b.rowIndex
    );
    const cancelledRfpNos = Array.from(
      new Set(
        cancelledRfps
          .map((r) => (r.rfpNo || '').trim())
          .filter((no) => no && !no.toLowerCase().endsWith('-removed'))
      )
    );
    const hasCancelledRfp = cancelledRfps.length > 0;
    const cancelStamp =
      cancelledRfps
        .map((r) => (r.rfpCancel || '').trim())
        .filter(Boolean)
        .slice(-1)[0] || '';

    const liveRfpKey = liveRfp
      ? buildPrfRfpKey(liveRfp.developer || m.developer, liveRfp.rfpNo).toLowerCase()
      : '';
    const liveCvOrs = liveRfpKey ? cvOrByRfpKey.get(liveRfpKey) || [] : [];
    const liveReplenishment = liveRfpKey ? repByRfpKey.get(liveRfpKey) || null : null;

    const changedFields: string[] = [];
    if (hasCancelledRfp && liveRfp && !liveRfp.isCancelled) {
      changedFields.push(
        `Old RFP Cancelled (${cancelledRfpNos.join(', ') || m.rfpNo || 'Prev'}) → Replaced by ${liveRfp.rfpNo}`
      );
    } else if (hasCancelledRfp && (!liveRfp || liveRfp.isCancelled)) {
      changedFields.push(
        `RFP Cancelled${cancelledRfpNos.length > 0 ? ` (${cancelledRfpNos.join(', ')})` : ''}`
      );
    } else if (liveRfp?.rfpNo && norm(liveRfp.rfpNo) !== norm(m.rfpNo)) {
      changedFields.push(`RFP No: ${m.rfpNo || '—'} → ${liveRfp.rfpNo}`);
    }
    if (liveRfp?.rfpDate && norm(liveRfp.rfpDate) !== norm(m.rfpDate)) {
      changedFields.push(`RFP Date: ${liveRfp.rfpDate}`);
    }
    if (liveRfp?.payType && norm(liveRfp.payType) !== norm(m.payType)) {
      changedFields.push(`Pay Type: ${m.payType || '—'} → ${liveRfp.payType}`);
    }
    if (liveRfp?.rfpAmount && norm(liveRfp.rfpAmount) !== norm(m.rfpAmount || m.amount)) {
      changedFields.push(`RFP Amt: ${liveRfp.rfpAmount}`);
    }
    if (liveRfp?.cvNumber && norm(liveRfp.cvNumber) !== norm(m.cvNo)) {
      changedFields.push(`CV No: ${m.cvNo || '—'} → ${liveRfp.cvNumber}`);
    }
    if (liveRfp?.cvDate && norm(liveRfp.cvDate) !== norm(m.cvDate)) {
      changedFields.push(`CV Date: ${liveRfp.cvDate}`);
    }
    if (liveRfp?.paymentDate && norm(liveRfp.paymentDate) !== norm(m.paymentDate)) {
      changedFields.push(`Payment Date: ${liveRfp.paymentDate}`);
    }
    if (liveCvOrs.length > (m.orCount || 0)) {
      changedFields.push(`OR/Receipts: ${liveCvOrs.length} encoded`);
    }
    if (liveReplenishment?.replenishmentStatus === 'Replenished') {
      changedFields.push(`Replenished (${liveReplenishment.dateReplenished || 'Tagged'})`);
    }
    if (
      liveOnline &&
      !(m.payType || '').toLowerCase().includes('prf') &&
      !(m.payType || '').toLowerCase().includes('online')
    ) {
      changedFields.push(`Moved to Online Pay (${liveOnline.status || 'Queued'})`);
    }
    if (liveSoa && norm(liveSoa.totalDue) !== norm(m.amount) && !liveRfp?.rfpAmount) {
      changedFields.push(`SOA Total: ${m.amount || '—'} → ${liveSoa.totalDue}`);
    }

    let liveStage = 'Promoted (SOA)';
    if (liveRfp?.isCancelled) liveStage = 'RFP Cancelled';
    else if (liveReplenishment?.replenishmentStatus === 'Replenished') liveStage = 'Replenished';
    else if (liveCvOrs.length > 0) liveStage = 'Paid (OR Encoded)';
    else if (liveRfp?.cvNumber) liveStage = 'CV Released';
    else if (liveRfp?.rfpNo) {
      liveStage = hasCancelledRfp ? 'Replaced After Cancel' : 'RFP Created';
    } else if (liveOnline) liveStage = `Online (${liveOnline.status || 'Queued'})`;

    const isCompletedTransaction =
      !liveRfp?.isCancelled &&
      Boolean(
        liveReplenishment?.replenishmentStatus === 'Replenished' ||
          liveCvOrs.length > 0 ||
          liveRfp?.cvNumber
      );

    return {
      migrated: m,
      isClosedInOldDb,
      isCompletedTransaction,
      liveSoa,
      liveOnline,
      liveRfp,
      cancelledRfps,
      hasCancelledRfp,
      cancelledRfpNos,
      cancelStamp,
      liveCvOrs,
      liveReplenishment,
      liveStage,
      changedFields,
      hasNewChanges: changedFields.length > 0 || hasCancelledRfp,
    };
  });
}

export async function setMigratedCloseoutStatus(
  dbConfig: DatabaseConfig,
  rowIndexes: number[],
  status: 'Closed_In_Old_DB' | 'Migrated_To_Live',
  actor?: { username?: string; role?: string },
  note?: string
): Promise<{ updatedCount: number; status: string; rowIndexes: number[] }> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Updating Old DB Closeout status requires the deployed Apps Script URL (v2.9.1+).');
  }
  const res = await appsScriptPost<{ updatedCount: number; status: string; rowIndexes: number[] }>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsSetMigratedCloseoutStatus',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      rowIndexes,
      status,
      note: note || '',
      auditMeta: buildAuditMeta({
        actorUsername: actor?.username || 'user',
        actorRole: actor?.role || '',
        moduleSource: '2026 Cutover · Old DB Closeout',
      }),
    },
    60000
  );
  invalidateBillingSnapshotCache();
  invalidateMigratedSessionCache();
  return res;
}

export async function rollbackPromotedMigrated(
  dbConfig: DatabaseConfig,
  items: Array<{ migratedRowIndex: number; soaId: string }>,
  actor?: { username?: string; role?: string },
  reason?: string
): Promise<{
  rolledBack: boolean;
  counts: {
    soa: number;
    onlinePayment: number;
    rfp: number;
    cvOr: number;
    migratedReset: number;
  };
}> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Rolling back promoted migrated rows requires the deployed Apps Script URL (v2.9.2+).');
  }
  const res = await appsScriptPost<{
    rolledBack: boolean;
    counts: {
      soa: number;
      onlinePayment: number;
      rfp: number;
      cvOr: number;
      migratedReset: number;
    };
  }>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsRollbackPromotedMigrated',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      items,
      reason: reason || '',
      auditMeta: buildAuditMeta({
        actorUsername: actor?.username || 'user',
        actorRole: actor?.role || '',
        moduleSource: '2026 Cutover · Rollback Promotion',
      }),
    },
    90000
  );
  invalidateBillingSnapshotCache();
  return res;
}

export async function upsertOnlineReplenishment(
  dbConfig: DatabaseConfig,
  items: Array<Record<string, string | number>>,
  actor?: { username?: string; role?: string }
): Promise<{ upsertedCount: number; insertedCount: number; updatedCount: number; syncedAt: string }> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Updating Online_Replenishment requires the deployed Apps Script URL (v2.9.0+).');
  }
  const res = await appsScriptPost<{
    upsertedCount: number;
    insertedCount: number;
    updatedCount: number;
    syncedAt: string;
  }>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsUpsertOnlineReplenishment',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      items,
      auditMeta: buildAuditMeta({
        actorUsername: actor?.username || 'user',
        actorRole: actor?.role || '',
        moduleSource: 'Online Replenishment',
      }),
    },
    60000
  );
  invalidateBillingSnapshotCache();
  return res;
}

/**
 * Tags or untags an SOA as Contested in the `SOA` sheet (auto-adding additive
 * `Contest Status`, `Contest Reason`, `Contested Date`, `Contested By` columns if missing).
 * If the SOA also has an unpaid `Online_Payment` row, syncs its Status to `Contested` / `Pending`
 * so contested SOAs are automatically held out of Online Payment Desk `To Pay Online`.
 */
export async function setSoaContestedStatus(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot | null,
  soa: SoaRecord,
  contested: boolean,
  reason: string,
  actor?: { username?: string; role?: string; moduleSource?: string }
): Promise<void> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Tagging SOA Contested requires the deployed Apps Script URL.');
  }
  const cleanReason = (reason || '').trim();
  const actorName = (actor?.username || 'user').trim();
  const moduleSource = actor?.moduleSource || 'SOA Contested';

  // Ensure additive contest columns exist on SOA
  const existingHeaders = (snapshot?.soaHeaders || []).map((h) => h.trim().toLowerCase());
  const missingContestHeader = SOA_CONTEST_EXTRA_HEADERS.some(
    (h) => !existingHeaders.includes(h.toLowerCase())
  );
  if (missingContestHeader) {
    await appsScriptPost(
      dbConfig.appsScriptUrl,
      {
        action: 'opsSyncHeaders',
        spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        sheetName: OPERATIONAL_BILLING_TABS.SOA,
        headers: [...SOA_SHEET_HEADERS, ...SOA_CONTEST_EXTRA_HEADERS],
      },
      30000
    );
  }

  const soaUpdates: Record<string, string | number> = {
    'Contest Status': contested ? 'Contested' : '',
    'Contest Reason': contested ? cleanReason : '',
    'Contested Date': contested ? todaySheetDate() : '',
    'Contested By': contested ? actorName : '',
  };

  await appsScriptPost(
    dbConfig.appsScriptUrl,
    {
      action: 'opsUpdateRow',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: OPERATIONAL_BILLING_TABS.SOA,
      rowIndex: soa.rowIndex,
      record: soaUpdates,
      ...(soa.soaId
        ? { expectedKeyColumn: 'SOA ID', expectedKeyValue: soa.soaId }
        : {}),
      auditMeta: buildAuditMeta({
        actorUsername: actorName,
        actorRole: actor?.role || '',
        moduleSource,
        actionType: 'UPDATE',
        recordKey: soa.soaId || `${soa.accountNo}-${soa.month}-${soa.year}`,
        summary: contested
          ? `Marked SOA ${soa.soaId || soa.accountNo} (${soa.month} ${soa.year}) as Contested${cleanReason ? `: ${cleanReason}` : ''}`
          : `Resolved/Uncontested SOA ${soa.soaId || soa.accountNo} (${soa.month} ${soa.year})`,
      }),
    },
    30000
  );

  // Sync matching unpaid Online_Payment row if present
  if (snapshot && soa.soaId) {
    const matchingOnline = (snapshot.onlinePaymentRows || []).find(
      (op) =>
        op.soaId &&
        op.soaId.trim().toLowerCase() === soa.soaId.trim().toLowerCase() &&
        !isOnlinePaymentRecordPaid(op) &&
        !isMovedToChequeStatus(op.status) &&
        !(op.status || '').toLowerCase().includes('consolidated into')
    );
    if (matchingOnline) {
      await appsScriptPost(
        dbConfig.appsScriptUrl,
        {
          action: 'opsUpdateRow',
          spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          rowIndex: matchingOnline.rowIndex,
          record: {
            Status: contested ? 'Contested' : 'Pending',
          },
          expectedKeyColumn: 'SOA ID',
          expectedKeyValue: matchingOnline.soaId,
          auditMeta: buildAuditMeta({
            actorUsername: actorName,
            actorRole: actor?.role || '',
            moduleSource,
            actionType: 'UPDATE',
            recordKey: matchingOnline.soaId,
            summary: contested
              ? `Synced Online_Payment row to Contested for ${matchingOnline.soaId}`
              : `Restored Online_Payment row to Pending for ${matchingOnline.soaId}`,
          }),
        },
        30000
      );
    }
  }

  invalidateBillingSnapshotCache();
}

/**
 * Estimates the next billing cycle maturity date for a deferred Online SOA:
 *   1) Date To + 30 days (preferred cycle end)
 *   2) Due Date + 28 days
 *   3) Today + 30 days
 */
export function estimateNextCycleDeferDate(dateTo?: string, dueDate?: string): string {
  const addDays = (iso: string, days: number): string => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    if (!m) return '';
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
    return d.toISOString().slice(0, 10);
  };
  const toIso = parseSheetDateToIso(dateTo || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(toIso)) {
    const est = addDays(toIso, 30);
    if (est) return est;
  }
  const dueIso = parseSheetDateToIso(dueDate || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueIso)) {
    const est = addDays(dueIso, 28);
    if (est) return est;
  }
  return addDays(todaySheetDate(), 30) || todaySheetDate();
}

function periodSortKey(yearRaw: string, monthRaw: string): number {
  const y = Number(normalizeYearValue(yearRaw));
  const mName = parseBillMonthValue(monthRaw) || normalizeMonthName(monthRaw);
  const mIdx = SOA_MONTH_OPTIONS.findIndex((m) => m.toLowerCase() === mName.toLowerCase());
  if (!Number.isFinite(y) || y < 2000 || mIdx < 0) return -1;
  return y * 12 + mIdx;
}

/**
 * Finds any un-RFP'd, unpaid Deferred (Next Cycle) SOAs for the same Account
 * (account-equivalence aware) whose billing period is earlier than (year, month).
 * Used by Bill Intake (Auto & Manual) to auto-release prior deferred bills when
 * the next cycle's bill arrives.
 */
export function findPriorDeferredSoasForAccount(
  snapshot: BillingWorkspaceSnapshot | null,
  accountNo: string,
  year: string,
  month: string
): SoaRecord[] {
  if (!snapshot) return [];
  const normKey = normalizeAccountKey(accountNo);
  if (!normKey) return [];
  const equivSet = new Set<string>([normKey]);
  const mapped = snapshot.accountEquivalenceMap?.get(normKey);
  if (mapped) {
    for (const k of mapped) equivSet.add(k);
  }
  const incomingKey = periodSortKey(year, month);

  return (snapshot.soaAll || []).filter((s) => {
    if (s.isCancelled || s.hasRfp || !s.isDeferred) return false;
    const sNorm = normalizeAccountKey(s.accountNo);
    if (!sNorm || !equivSet.has(sNorm)) return false;
    const sKey = periodSortKey(s.year, s.month);
    if (incomingKey > 0 && sKey > 0) {
      return sKey < incomingKey;
    }
    return true;
  });
}

/**
 * Defers or releases an Online SOA ("Deferred (Next Cycle)") in the `SOA` sheet
 * (auto-adding additive `Defer Status`, `Defer Until Date`, `Defer Reason`, `Deferred Date`,
 * `Deferred By` columns if missing).
 * If the SOA also has an unpaid `Online_Payment` row, syncs its Status to
 * `Deferred (Next Cycle)` / `Pending` so it is automatically hidden from Online Payment Desk
 * `To Pay Online` until maturity or release.
 */
export async function setSoaDeferredStatus(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot | null,
  soa: SoaRecord,
  deferred: boolean,
  options: { deferUntilDate?: string; reason?: string; releaseNote?: string },
  actor?: { username?: string; role?: string; moduleSource?: string }
): Promise<void> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Deferring an Online SOA requires the deployed Apps Script URL.');
  }
  const cleanReason = (options.reason || '').trim();
  const cleanUntil =
    parseSheetDateToIso(options.deferUntilDate || '') || (options.deferUntilDate || '').trim();
  const actorName = (actor?.username || 'user').trim();
  const moduleSource = actor?.moduleSource || 'Online Pay · Deferred (Next Cycle)';

  // Ensure additive defer columns exist on SOA
  const existingHeaders = (snapshot?.soaHeaders || []).map((h) => h.trim().toLowerCase());
  const missingDeferHeader = SOA_DEFER_EXTRA_HEADERS.some(
    (h) => !existingHeaders.includes(h.toLowerCase())
  );
  if (missingDeferHeader) {
    const mergedHeaders = [
      ...(snapshot?.soaHeaders && snapshot.soaHeaders.length > 0
        ? snapshot.soaHeaders
        : [...SOA_SHEET_HEADERS, ...SOA_CONTEST_EXTRA_HEADERS]),
      ...SOA_DEFER_EXTRA_HEADERS.filter((h) => !existingHeaders.includes(h.toLowerCase())),
    ];
    await appsScriptPost(
      dbConfig.appsScriptUrl,
      {
        action: 'opsSyncHeaders',
        spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        sheetName: OPERATIONAL_BILLING_TABS.SOA,
        headers: mergedHeaders,
      },
      30000
    );
  }

  const soaUpdates: Record<string, string | number> = {
    'Defer Status': deferred ? 'Deferred' : '',
    'Defer Until Date': deferred ? cleanUntil : '',
    'Defer Reason': deferred ? cleanReason : '',
    'Deferred Date': deferred ? todaySheetDate() : '',
    'Deferred By': deferred ? actorName : '',
  };

  await appsScriptPost(
    dbConfig.appsScriptUrl,
    {
      action: 'opsUpdateRow',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: OPERATIONAL_BILLING_TABS.SOA,
      rowIndex: soa.rowIndex,
      record: soaUpdates,
      ...(soa.soaId ? { expectedKeyColumn: 'SOA ID', expectedKeyValue: soa.soaId } : {}),
      auditMeta: buildAuditMeta({
        actorUsername: actorName,
        actorRole: actor?.role || '',
        moduleSource,
        actionType: 'UPDATE',
        recordKey: soa.soaId || `${soa.accountNo}-${soa.month}-${soa.year}`,
        summary: deferred
          ? `Deferred Online SOA ${soa.soaId || soa.accountNo} (${soa.month} ${soa.year}) until ${cleanUntil || 'next cycle'}${cleanReason ? `: ${cleanReason}` : ''}`
          : `Released Deferred Online SOA ${soa.soaId || soa.accountNo} (${soa.month} ${soa.year})${options.releaseNote ? ` (${options.releaseNote})` : ''}`,
      }),
    },
    30000
  );

  // Sync matching unpaid Online_Payment row if present
  if (snapshot && soa.soaId) {
    const matchingOnline = (snapshot.onlinePaymentRows || []).find(
      (op) =>
        op.soaId &&
        op.soaId.trim().toLowerCase() === soa.soaId.trim().toLowerCase() &&
        !isOnlinePaymentRecordPaid(op) &&
        !isMovedToChequeStatus(op.status) &&
        !(op.status || '').toLowerCase().includes('consolidated into')
    );
    if (matchingOnline) {
      await appsScriptPost(
        dbConfig.appsScriptUrl,
        {
          action: 'opsUpdateRow',
          spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          rowIndex: matchingOnline.rowIndex,
          record: {
            Status: deferred ? 'Deferred (Next Cycle)' : 'Pending',
          },
          expectedKeyColumn: 'SOA ID',
          expectedKeyValue: matchingOnline.soaId,
          auditMeta: buildAuditMeta({
            actorUsername: actorName,
            actorRole: actor?.role || '',
            moduleSource,
            actionType: 'UPDATE',
            recordKey: matchingOnline.soaId,
            summary: deferred
              ? `Synced Online_Payment row to Deferred (Next Cycle) for ${matchingOnline.soaId}`
              : `Restored Online_Payment row to Pending for ${matchingOnline.soaId}`,
          }),
        },
        30000
      );
    }
  }

  invalidateBillingSnapshotCache();
}

/**
 * Tag or undo/reverse a Non-Bill SOA (or Manual Loss SOA) as a Loss in the SOA sheet.
 * Reversible in 1 click and audited to Audit_Change_Log.
 */
export async function setSoaLossStatus(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot | null,
  soa: { rowIndex: number; soaId: string; accountNo?: string; type?: string },
  markAsLoss: boolean,
  options: { lossDate?: string; reason?: string; sourceFund?: string },
  actor?: { username?: string; role?: string; moduleSource?: string }
): Promise<void> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Tagging a Loss requires the deployed Apps Script URL.');
  }
  const actorName = (actor?.username || 'user').trim();
  const moduleSource = actor?.moduleSource || 'Online Pay · Losses';
  const cleanReason = (options.reason || '').trim();
  const cleanFund = (options.sourceFund || '').trim();
  const cleanDate =
    parseSheetDateToIso(options.lossDate || '') ||
    (options.lossDate || '').trim() ||
    todaySheetDate();

  const existingHeaders = (snapshot?.soaHeaders || []).map((h) => h.trim().toLowerCase());
  const missingLossHeader = SOA_LOSS_EXTRA_HEADERS.some(
    (h) => !existingHeaders.includes(h.toLowerCase())
  );
  if (missingLossHeader && snapshot) {
    const mergedHeaders = [
      ...(snapshot.soaHeaders && snapshot.soaHeaders.length > 0
        ? snapshot.soaHeaders
        : [...SOA_SHEET_HEADERS, ...SOA_CONTEST_EXTRA_HEADERS, ...SOA_DEFER_EXTRA_HEADERS]),
      ...SOA_LOSS_EXTRA_HEADERS.filter((h) => !existingHeaders.includes(h.toLowerCase())),
    ];
    await appsScriptPost(
      dbConfig.appsScriptUrl,
      {
        action: 'opsSyncHeaders',
        spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        sheetName: OPERATIONAL_BILLING_TABS.SOA,
        headers: mergedHeaders,
      },
      30000
    );
  }

  const isManualLoss = /^soa-loss-/i.test((soa.soaId || '').trim());
  const record: Record<string, string> = markAsLoss
    ? {
        'Loss Status': 'Loss',
        'Loss Date': cleanDate,
        'Loss Reason': cleanReason || 'Tagged as Loss',
        'Loss Source Fund': cleanFund,
        'Loss By': actorName,
      }
    : isManualLoss
    ? {
        'Loss Status': 'Reversed',
        Type: SOA_CANCELLED_TYPE,
        'Loss Reason': cleanReason || `Reversed by ${actorName}`,
      }
    : {
        'Loss Status': '',
        'Loss Date': '',
        'Loss Reason': '',
        'Loss Source Fund': '',
        'Loss By': '',
      };

  await appsScriptPost(
    dbConfig.appsScriptUrl,
    {
      action: 'opsUpdateRow',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: OPERATIONAL_BILLING_TABS.SOA,
      rowIndex: soa.rowIndex,
      record,
      expectedKeyColumn: soa.soaId ? 'SOA ID' : '',
      expectedKeyValue: soa.soaId || '',
      auditMeta: buildAuditMeta({
        actorUsername: actorName,
        actorRole: actor?.role || '',
        moduleSource,
        actionType: 'UPDATE',
        recordKey: soa.soaId || `Row #${soa.rowIndex}`,
        summary: markAsLoss
          ? `Tagged ${soa.soaId || soa.accountNo} (${soa.type || 'Non-Bill'}) as Loss${cleanReason ? ` (${cleanReason})` : ''}`
          : `Reversed/Restored Loss on ${soa.soaId || soa.accountNo}`,
      }),
    },
    30000
  );

  // Sync matching Online_Payment row if present
  if (snapshot && soa.soaId) {
    const matchingOnline = (snapshot.onlinePaymentRows || []).find(
      (op) =>
        op.soaId &&
        op.soaId.trim().toLowerCase() === soa.soaId.trim().toLowerCase() &&
        !isMovedToChequeStatus(op.status) &&
        !(op.status || '').toLowerCase().includes('consolidated into')
    );
    if (matchingOnline) {
      const hasPaidEvidence = Boolean(
        (matchingOnline.paymentDate || '').trim() ||
          (matchingOnline.actualAmountPaid || '').trim()
      );
      await appsScriptPost(
        dbConfig.appsScriptUrl,
        {
          action: 'opsUpdateRow',
          spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
          rowIndex: matchingOnline.rowIndex,
          record: {
            Status: markAsLoss ? 'Tagged as Loss' : hasPaidEvidence ? 'Paid Online' : 'Queued',
          },
          expectedKeyColumn: 'SOA ID',
          expectedKeyValue: matchingOnline.soaId,
          auditMeta: buildAuditMeta({
            actorUsername: actorName,
            actorRole: actor?.role || '',
            moduleSource,
            actionType: 'UPDATE',
            recordKey: matchingOnline.soaId,
            summary: markAsLoss
              ? `Synced Online_Payment row to Tagged as Loss for ${matchingOnline.soaId}`
              : `Restored Online_Payment row from Loss for ${matchingOnline.soaId}`,
          }),
        },
        30000
      );
    }
  }

  invalidateBillingSnapshotCache();
}

/**
 * Creates a Manual Loss entry directly in the SOA sheet (SOA-LOSS-...) with Loss Status = 'Loss'.
 */
export async function createManualLossSoa(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot | null,
  input: {
    type: string;
    lossDate: string;
    amount: number;
    developer?: string;
    payee?: string;
    accountNo?: string;
    sourceFund?: string;
    reason?: string;
  },
  actor?: { username?: string; role?: string; moduleSource?: string }
): Promise<{ soaId: string }> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Adding a Manual Loss requires the deployed Apps Script URL.');
  }
  if (!(input.amount > 0)) {
    throw new Error('Loss amount must be greater than 0.');
  }
  const actorName = (actor?.username || 'user').trim();
  const moduleSource = actor?.moduleSource || 'Online Pay · Losses';
  const cleanDate = parseSheetDateToIso(input.lossDate) || input.lossDate || todaySheetDate();
  const yr = cleanDate.slice(0, 4);
  const moIdx = parseInt(cleanDate.slice(5, 7), 10) - 1;
  const mo = moIdx >= 0 && moIdx < 12 ? SOA_MONTH_OPTIONS[moIdx] : '';
  const ts = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  const soaId = `SOA-LOSS-${ts}-${Math.floor(10 + Math.random() * 89)}`;

  const existingHeaders = (snapshot?.soaHeaders || []).map((h) => h.trim().toLowerCase());
  const missingLossHeader = SOA_LOSS_EXTRA_HEADERS.some(
    (h) => !existingHeaders.includes(h.toLowerCase())
  );
  if (missingLossHeader && snapshot) {
    const mergedHeaders = [
      ...(snapshot.soaHeaders && snapshot.soaHeaders.length > 0
        ? snapshot.soaHeaders
        : [...SOA_SHEET_HEADERS, ...SOA_CONTEST_EXTRA_HEADERS, ...SOA_DEFER_EXTRA_HEADERS]),
      ...SOA_LOSS_EXTRA_HEADERS.filter((h) => !existingHeaders.includes(h.toLowerCase())),
    ];
    await appsScriptPost(
      dbConfig.appsScriptUrl,
      {
        action: 'opsSyncHeaders',
        spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        sheetName: OPERATIONAL_BILLING_TABS.SOA,
        headers: mergedHeaders,
      },
      30000
    );
  }

  await appsScriptPost(
    dbConfig.appsScriptUrl,
    {
      action: 'opsBatchAppendRows',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: OPERATIONAL_BILLING_TABS.SOA,
      headerRowIndex: 1,
      records: [
        {
          'SOA ID': soaId,
          Type: input.type || 'Penalties',
          Year: yr,
          Month: mo,
          'Account No': (input.accountNo || '').trim() || 'MANUAL-LOSS',
          Payee: (input.payee || '').trim(),
          Developer: (input.developer || '').trim(),
          'Due Date': cleanDate,
          'Current Due': input.amount.toFixed(2),
          'Total Due': input.amount.toFixed(2),
          'Is One-Off': 'Yes',
          'Loss Status': 'Loss',
          'Loss Date': cleanDate,
          'Loss Reason': (input.reason || '').trim() || 'Manual Loss',
          'Loss Source Fund': (input.sourceFund || '').trim(),
          'Loss By': actorName,
        },
      ],
      auditMeta: buildAuditMeta({
        actorUsername: actorName,
        actorRole: actor?.role || '',
        moduleSource,
        actionType: 'CREATE',
        recordKey: soaId,
        summary: `Added Manual Loss ${soaId} (${input.type} ₱${input.amount.toFixed(2)})`,
      }),
    },
    30000
  );

  invalidateBillingSnapshotCache();
  return { soaId };
}

/**
 * Trigger A: Automatically releases any prior Deferred (Next Cycle) SOAs for the same account
 * when a newer billing cycle is saved in Bill Intake (auto or manual).
 */
export async function releasePriorDeferredSoasOnNewBill(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot | null,
  newBill: { accountNo: string; year: string; month: string; soaId?: string },
  actor?: { username?: string; role?: string }
): Promise<SoaRecord[]> {
  const priorDeferred = findPriorDeferredSoasForAccount(
    snapshot,
    newBill.accountNo,
    newBill.year,
    newBill.month
  );
  if (priorDeferred.length === 0) return [];
  const released: SoaRecord[] = [];
  for (const soa of priorDeferred) {
    try {
      await setSoaDeferredStatus(
        dbConfig,
        snapshot,
        soa,
        false,
        {
          releaseNote: `Auto-released on filing ${newBill.month} ${newBill.year} bill${newBill.soaId ? ` (${newBill.soaId})` : ''}`,
        },
        {
          username: actor?.username || 'user',
          role: actor?.role || '',
          moduleSource: 'Bill Intake · Auto-Release Deferred',
        }
      );
      released.push(soa);
    } catch {
      // Non-blocking: never fail the primary Bill Intake save
    }
  }
  return released;
}

/* ==================== PHASE 2A LEAN-SCHEMA & PHASE 2B EXTERNAL OUTBOUND ==================== */

const INTERNAL_OUTBOUND_ENABLED_KEY = 'ubpp_phase2b_internal_outbound_enabled_v1';
const EXTERNAL_OUTBOUND_ENABLED_KEY = 'ubpp_phase2b_external_outbound_enabled_v1';

export function getInternalOutboundEnabledPref(): boolean {
  try {
    const raw = window.localStorage.getItem(INTERNAL_OUTBOUND_ENABLED_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function setInternalOutboundEnabledPref(enabled: boolean): void {
  try {
    window.localStorage.setItem(INTERNAL_OUTBOUND_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

export function getExternalOutboundEnabledPref(): boolean {
  try {
    const raw = window.localStorage.getItem(EXTERNAL_OUTBOUND_ENABLED_KEY);
    if (raw === '0' || raw === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function setExternalOutboundEnabledPref(enabled: boolean): void {
  try {
    window.localStorage.setItem(EXTERNAL_OUTBOUND_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage errors
  }
}

function classifyExternalPayType(
  rawPayType: string | undefined,
  isOnlineFlag: boolean,
  rfpNo?: string
): 'Online' | 'Cheque' | 'Advance' {
  const low = (rawPayType || '').trim().toLowerCase();
  if (low === 'advance' || (rfpNo || '').trim().toUpperCase().endsWith('-ADV')) {
    return 'Advance';
  }
  if (
    isOnlineFlag ||
    low.includes('online') ||
    low.includes('prf') ||
    low.includes('e-bank') ||
    low.includes('ebank') ||
    low.includes('gcash') ||
    low.includes('maya') ||
    low.includes('liquidat')
  ) {
    return 'Online';
  }
  return 'Cheque';
}

/**
 * Builds the ultra-lean 14-column External Outbound feed (`Request_Status_Feed` in
 * `1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA`) for live Submission System status lookups.
 *
 * Includes all required lookup keys (`Request ID`, `Account No`, `Year`, `Month`, `Helper`,
 * `Transaction Type`) + all 6 critical status fields (`RFP Number`, `RFP Date`, `CV Number`,
 * `CV Date`, `Pay Type` [Cheque/Online/Advance], `Pay Date`) + `Status` + `Last Updated`.
 * Covers every live operational request across `SOA`, `Online_Payment`, `RFP_Request`, and `CV_OR`.
 */
export function buildExternalOutboundFeedPayload(
  snapshot: BillingWorkspaceSnapshot
): { rows: Array<Record<string, string>> } {
  const nowStamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const soaById = new Map<string, SoaRecord>();
  for (const s of snapshot.soaAll || []) {
    if (s.soaId) soaById.set(s.soaId.trim().toLowerCase(), s);
  }

  const onlineBySoaId = new Map<string, OnlinePaymentRecord>();
  const onlineByHelper = new Map<string, OnlinePaymentRecord>();
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    if (op.soaId) {
      const k = op.soaId.trim().toLowerCase();
      if (!onlineBySoaId.has(k) || isOnlinePaymentRecordPaid(op)) {
        onlineBySoaId.set(k, op);
      }
    }
    const h = buildPrfHelperKey(op.month, op.year, op.accountNo).toLowerCase();
    if (h && (!onlineByHelper.has(h) || isOnlinePaymentRecordPaid(op))) {
      onlineByHelper.set(h, op);
    }
  }

  // Latest OR receipt date per RFP No (fallback Pay Date for Cheque RFPs when RFP.Payment Date is blank)
  const latestOrDateByRfpNo = new Map<string, string>();
  for (const cv of snapshot.cvOrAll || []) {
    const key = (cv.rfpNo || '').trim().toLowerCase();
    const dt = parseSheetDateToIso(cv.receiptDate || '');
    if (!key || !dt) continue;
    const prev = latestOrDateByRfpNo.get(key) || '';
    if (!prev || dt > prev) latestOrDateByRfpNo.set(key, dt);
  }

  const out: Array<Record<string, string>> = [];
  const emittedSoaIds = new Set<string>();
  const emittedRfpKeys = new Set<string>();
  const emittedHelperTypes = new Set<string>();

  // 1. Emit active RFPs first (then cancelled RFPs only if no active replacement exists for that Request ID / Helper)
  const orderedRfps = [...(snapshot.rfpAll || [])].sort((a, b) => {
    if (a.isCancelled !== b.isCancelled) return a.isCancelled ? 1 : -1;
    return a.rowIndex - b.rowIndex;
  });

  for (const rfp of orderedRfps) {
    const soa = rfp.requestId ? soaById.get(rfp.requestId.trim().toLowerCase()) : undefined;
    const reqId = (rfp.requestId || soa?.soaId || '').trim();
    const accNo = extractBaseAccountNo(rfp.accountNo || soa?.accountNo || '');
    const year = normalizeYearValue(rfp.year || soa?.year || '');
    const month = normalizeMonthName(rfp.month || soa?.month || '');
    const helper = buildPrfHelperKey(month, year, accNo);
    const txType = (rfp.transactionType || soa?.type || 'Bills').trim() || 'Bills';
    if (!reqId && !helper) continue;

    const reqIdLow = reqId.toLowerCase();
    const helperTypeKey = `${helper.toLowerCase()}|${txType.toLowerCase()}`;
    const rfpNoClean = (rfp.rfpNo || '').trim();
    const dedupRfpKey = `${reqIdLow || helperTypeKey}|${rfpNoClean.toLowerCase()}`;
    if (emittedRfpKeys.has(dedupRfpKey)) continue;

    // Skip cancelled RFP if an active RFP for the same Request ID / Helper+Type was already emitted
    if (
      rfp.isCancelled &&
      ((reqIdLow && emittedSoaIds.has(reqIdLow)) || emittedHelperTypes.has(helperTypeKey))
    ) {
      continue;
    }

    emittedRfpKeys.add(dedupRfpKey);
    if (!rfp.isCancelled) {
      if (reqIdLow) emittedSoaIds.add(reqIdLow);
      if (helper) emittedHelperTypes.add(helperTypeKey);
    }

    const op =
      (reqIdLow ? onlineBySoaId.get(reqIdLow) : undefined) ||
      (helper ? onlineByHelper.get(helper.toLowerCase()) : undefined);
    const payType = classifyExternalPayType(
      rfp.payType || op?.payType,
      rfp.isOnlineLiquidation || Boolean(op),
      rfpNoClean
    );

    const orFallbackDate = rfpNoClean
      ? latestOrDateByRfpNo.get(rfpNoClean.toLowerCase()) || ''
      : '';
    const payDateIso =
      payType === 'Online'
        ? op?.paymentDate || rfp.paymentDate || ''
        : rfp.paymentDate || orFallbackDate || '';

    let statusLabel = rfp.rfpStatus || 'RFP Processing';
    if (rfp.isCancelled) {
      statusLabel = 'Cancelled';
    } else if (soa?.lifecycleStatus) {
      statusLabel = soa.lifecycleStatus;
    } else if (payType === 'Online') {
      statusLabel = rfp.cvNumber ? 'Paid & Liquidated' : 'RFP Processing';
    } else if (payDateIso) {
      statusLabel = 'Paid';
    } else if (rfp.cvNumber) {
      statusLabel = 'Cheque Released';
    }

    out.push({
      'Request ID': reqId,
      'Account No': accNo,
      Year: year,
      Month: month,
      Helper: helper,
      'Transaction Type': txType,
      'RFP Number': rfpNoClean,
      'RFP Date': formatIsoDateForSheet(rfp.rfpDate || ''),
      'CV Number': (rfp.cvNumber || '').trim(),
      'CV Date': formatIsoDateForSheet(rfp.cvDate || ''),
      'Pay Type': payType,
      'Pay Date': formatIsoDateForSheet(payDateIso),
      Status: statusLabel,
      'Last Updated': nowStamp,
    });
  }

  // Index active RFPs by SOA ID and by (equivAccount|year|month) so consolidated older Online_Payment
  // rows inherit the parent latest row's RFP Number, RFP Date, CV Number, CV Date, Pay Date, and status!
  const activeRfpBySoaIdOut = new Map<string, RfpRecord>();
  const activeRfpByAccPeriodOut = new Map<string, RfpRecord>();
  for (const rfp of orderedRfps) {
    if (rfp.isCancelled) continue;
    const idLow = (rfp.requestId || '').trim().toLowerCase();
    if (idLow && !activeRfpBySoaIdOut.has(idLow)) activeRfpBySoaIdOut.set(idLow, rfp);
    const accN = normalizeAccountKey(rfp.accountNo);
    const yrN = normalizeYearValue(rfp.year);
    const moN = normalizeMonthName(rfp.month).toLowerCase();
    if (accN && yrN && moN) {
      const equivs = snapshot.accountEquivalenceMap?.get(accN) || new Set([accN]);
      for (const eq of equivs) {
        const k = `${eq}|${yrN}|${moN}`;
        if (!activeRfpByAccPeriodOut.has(k)) activeRfpByAccPeriodOut.set(k, rfp);
      }
    }
  }
  const primaryOnlineByAccPeriodOut = new Map<string, OnlinePaymentRecord>();
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status) || isConsolidatedOnlinePaymentStatus(op.status)) continue;
    const accN = normalizeAccountKey(op.accountNo);
    const yrN = normalizeYearValue(op.year);
    const moN = normalizeMonthName(op.month).toLowerCase();
    if (!accN || !yrN || !moN) continue;
    const equivs = snapshot.accountEquivalenceMap?.get(accN) || new Set([accN]);
    for (const eq of equivs) {
      const k = `${eq}|${yrN}|${moN}`;
      const prev = primaryOnlineByAccPeriodOut.get(k);
      if (!prev || isOnlinePaymentRecordPaid(op)) primaryOnlineByAccPeriodOut.set(k, op);
    }
  }

  // 2. Emit Online_Payment rows that do NOT yet have an RFP (so Online Pay Date & status update immediately!)
  for (const op of snapshot.onlinePaymentRows || []) {
    if (isMovedToChequeStatus(op.status)) continue;
    const soa = op.soaId ? soaById.get(op.soaId.trim().toLowerCase()) : undefined;
    const reqId = (op.soaId || soa?.soaId || '').trim();
    const accNo = extractBaseAccountNo(op.accountNo || soa?.accountNo || '');
    const year = normalizeYearValue(op.year || soa?.year || '');
    const month = normalizeMonthName(op.month || soa?.month || '');
    const helper = buildPrfHelperKey(month, year, accNo);
    const txType = (op.type || soa?.type || 'Bills').trim() || 'Bills';
    if (!reqId && !helper) continue;

    const reqIdLow = reqId.toLowerCase();
    const helperTypeKey = `${helper.toLowerCase()}|${txType.toLowerCase()}`;
    if ((reqIdLow && emittedSoaIds.has(reqIdLow)) || (helper && emittedHelperTypes.has(helperTypeKey))) {
      continue;
    }

    if (reqIdLow) emittedSoaIds.add(reqIdLow);
    if (helper) emittedHelperTypes.add(helperTypeKey);

    const isConsolidated = isConsolidatedOnlinePaymentStatus(op.status);
    let parentRfp: RfpRecord | undefined;
    let parentOp: OnlinePaymentRecord | undefined;
    if (isConsolidated) {
      const target = parseConsolidatedTargetPeriod(op.status);
      const accN = normalizeAccountKey(accNo);
      if (target && accN) {
        const pk = `${accN}|${target.year}|${target.month.toLowerCase()}`;
        parentOp = primaryOnlineByAccPeriodOut.get(pk);
        parentRfp =
          (parentOp?.soaId ? activeRfpBySoaIdOut.get(parentOp.soaId.trim().toLowerCase()) : undefined) ||
          activeRfpByAccPeriodOut.get(pk);
      }
    }

    const isPaid = isOnlinePaymentRecordPaidOrConsolidated(op);
    const statusLabel = soa?.isContested
      ? 'Contested'
      : soa?.isDeferredActive && !isPaid
      ? 'Deferred (Next Cycle)'
      : parentRfp
      ? parentRfp.cvNumber
        ? 'Paid & Liquidated'
        : 'RFP Processing'
      : isPaid
      ? 'Paid Online (For RFP)'
      : op.status || 'Queued Online';

    out.push({
      'Request ID': reqId,
      'Account No': accNo,
      Year: year,
      Month: month,
      Helper: helper,
      'Transaction Type': txType,
      'RFP Number': (parentRfp?.rfpNo || '').trim(),
      'RFP Date': formatIsoDateForSheet(parentRfp?.rfpDate || ''),
      'CV Number': (parentRfp?.cvNumber || '').trim(),
      'CV Date': formatIsoDateForSheet(parentRfp?.cvDate || ''),
      'Pay Type': 'Online',
      'Pay Date': formatIsoDateForSheet(op.paymentDate || parentOp?.paymentDate || ''),
      Status: statusLabel,
      'Last Updated': nowStamp,
    });
  }

  // 3. Emit remaining SOAs (un-RFP'd Cheque SOAs, Contested SOAs, Zero Bill / Advance auto-closed SOAs)
  for (const soa of snapshot.soaAll || []) {
    const reqId = (soa.soaId || '').trim();
    const accNo = extractBaseAccountNo(soa.accountNo || '');
    const year = normalizeYearValue(soa.year || '');
    const month = normalizeMonthName(soa.month || '');
    const helper = buildPrfHelperKey(month, year, accNo);
    const txType = (soa.type || 'Bills').trim() || 'Bills';
    if (!reqId && !helper) continue;

    const reqIdLow = reqId.toLowerCase();
    const helperTypeKey = `${helper.toLowerCase()}|${txType.toLowerCase()}`;
    if ((reqIdLow && emittedSoaIds.has(reqIdLow)) || (helper && emittedHelperTypes.has(helperTypeKey))) {
      continue;
    }

    if (reqIdLow) emittedSoaIds.add(reqIdLow);
    if (helper) emittedHelperTypes.add(helperTypeKey);

    const payType = classifyExternalPayType(
      soa.recommendedPayType,
      (soa.recommendedPayType || '').toLowerCase().includes('online')
    );

    out.push({
      'Request ID': reqId,
      'Account No': accNo,
      Year: year,
      Month: month,
      Helper: helper,
      'Transaction Type': txType,
      'RFP Number': '',
      'RFP Date': '',
      'CV Number': '',
      'CV Date': '',
      'Pay Type': payType,
      'Pay Date': '',
      Status: soa.isCancelled ? 'Cancelled' : soa.lifecycleStatus || 'SOA Encoded',
      'Last Updated': nowStamp,
    });
  }

  return { rows: out };
}

export interface ExternalOutboundFeedRow {
  rowIndex: number;
  'Request ID'?: string;
  'Account No'?: string;
  Year?: string;
  Month?: string;
  Helper?: string;
  'Transaction Type'?: string;
  'RFP Number'?: string;
  'RFP Date'?: string;
  'CV Number'?: string;
  'CV Date'?: string;
  'Pay Type'?: string;
  'Pay Date'?: string;
  Status?: string;
  'Last Updated'?: string;
  [key: string]: string | number | undefined;
}

export interface ExternalOutboundReadResult {
  spreadsheetId: string;
  sheetName: string;
  headers: string[];
  rowCount: number;
  rows: ExternalOutboundFeedRow[];
  freezeState?: OutboundFreezeInfo;
  readAt: string;
}

export async function fetchExternalOutboundRows(
  dbConfig: DatabaseConfig
): Promise<ExternalOutboundReadResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Reading External Outbound requires Apps Script Bridge mode (Code.gs v2.17.5+).');
  }
  return appsScriptPost<ExternalOutboundReadResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsReadExternalOutbound',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      targetSpreadsheetId: EXTERNAL_OUTBOUND_SPREADSHEET_ID,
      sheetName: EXTERNAL_OUTBOUND_SHEET_NAME,
    },
    60000
  );
}

export async function syncExternalOutboundFeed(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot,
  actor?: { username?: string; role?: string },
  options?: { trigger?: 'auto' | 'manual'; finalSyncAndFreeze?: boolean }
): Promise<ExternalOutboundSyncResult> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Syncing External Outbound requires the deployed Apps Script URL (v2.16.0+).');
  }
  const trigger = options?.trigger || 'manual';
  const finalSyncAndFreeze = Boolean(options?.finalSyncAndFreeze);
  const { rows } = buildExternalOutboundFeedPayload(snapshot);

  return appsScriptPost<ExternalOutboundSyncResult>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsSyncExternalOutbound',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      targetSpreadsheetId: EXTERNAL_OUTBOUND_SPREADSHEET_ID,
      sheetName: EXTERNAL_OUTBOUND_SHEET_NAME,
      rows,
      finalSyncAndFreeze,
      actorUsername: actor?.username || 'user',
      auditMeta: buildAuditMeta({
        actorUsername: actor?.username || 'user',
        actorRole: actor?.role || '',
        moduleSource: finalSyncAndFreeze
          ? 'External Outbound Final Sync & Freeze'
          : trigger === 'auto'
          ? 'External Outbound Status Feed (Auto)'
          : 'External Outbound Status Feed',
      }),
    },
    90000
  );
}

export async function setOutboundFreezeMode(
  dbConfig: DatabaseConfig,
  target: 'external' | 'internal' | 'both',
  frozen: boolean,
  actor?: { username?: string; role?: string }
): Promise<{
  target: 'external' | 'internal' | 'both';
  frozen: boolean;
  freezeState: { external: OutboundFreezeInfo; internal: OutboundFreezeInfo };
  updatedAt: string;
}> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Outbound freeze controls require Apps Script Bridge mode (Code.gs v2.17.6+).');
  }
  return appsScriptPost(
    dbConfig.appsScriptUrl,
    {
      action: 'opsSetOutboundFreeze',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      target,
      frozen,
      actorUsername: actor?.username || 'admin',
      auditMeta: buildAuditMeta({
        actorUsername: actor?.username || 'admin',
        actorRole: actor?.role || '',
        moduleSource: 'Outbound Update-Only Freeze Control',
      }),
    },
    60000
  );
}

export async function inspectPhase2Schema(
  dbConfig: DatabaseConfig
): Promise<Phase2SchemaInspection> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Inspecting Phase 2 schema requires Apps Script Bridge mode (Code.gs v2.16.0+).');
  }
  return appsScriptPost<Phase2SchemaInspection>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsInspectPhase2Schema',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      externalSpreadsheetId: EXTERNAL_OUTBOUND_SPREADSHEET_ID,
    },
    60000
  );
}

export async function trimForProcessBlankRows(
  dbConfig: DatabaseConfig,
  actorUsername: string
): Promise<{ previousMaxRows: number; newMaxRows: number; rowsDeleted: number; cellsFreed: number }> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Trimming For_Process requires Apps Script Bridge mode (Code.gs v2.16.0+).');
  }
  return appsScriptPost(
    dbConfig.appsScriptUrl,
    {
      action: 'opsTrimForProcessBlankRows',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      auditMeta: buildAuditMeta({
        actorUsername,
        moduleSource: 'Phase 2A Lean Schema (P2A-01)',
      }),
    },
    60000
  );
}

export async function backfillSoaPayeeSite(
  dbConfig: DatabaseConfig,
  actorUsername: string
): Promise<{
  addedHeaders: string[];
  updatedPayeeCount: number;
  updatedSiteCount: number;
  totalSoaRows: number;
}> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Backfilling SOA Payee/Site requires Apps Script Bridge mode (Code.gs v2.16.0+).');
  }
  const res = await appsScriptPost<{
    addedHeaders: string[];
    updatedPayeeCount: number;
    updatedSiteCount: number;
    totalSoaRows: number;
  }>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsBackfillSoaPayeeSite',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      auditMeta: buildAuditMeta({
        actorUsername,
        moduleSource: 'Phase 2A Lean Schema (P2A-02)',
      }),
    },
    90000
  );
  invalidateBillingSnapshotCache();
  return res;
}

export async function slimRfpRequestSchema(
  dbConfig: DatabaseConfig,
  confirmPhrase: string,
  actorUsername: string
): Promise<{
  removedColumns: string[];
  remainingColumns: string[];
  formulasCleared: number;
}> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Slimming RFP_Request requires Apps Script Bridge mode (Code.gs v2.16.0+).');
  }
  const res = await appsScriptPost<{
    removedColumns: string[];
    remainingColumns: string[];
    formulasCleared: number;
  }>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsSlimRfpRequestSchema',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      confirmPhrase,
      auditMeta: buildAuditMeta({
        actorUsername,
        moduleSource: 'Phase 2A Lean Schema (P2A-04)',
      }),
    },
    90000
  );
  invalidateBillingSnapshotCache();
  return res;
}

export async function slimOnlinePaymentSchema(
  dbConfig: DatabaseConfig,
  confirmPhrase: string,
  actorUsername: string
): Promise<{
  mergedChannelValues: number;
  removedColumns: string[];
  remainingColumns: string[];
}> {
  if (!dbConfig.appsScriptUrl) {
    throw new Error('Slimming Online_Payment requires Apps Script Bridge mode (Code.gs v2.16.0+).');
  }
  const res = await appsScriptPost<{
    mergedChannelValues: number;
    removedColumns: string[];
    remainingColumns: string[];
  }>(
    dbConfig.appsScriptUrl,
    {
      action: 'opsSlimOnlinePaymentSchema',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      confirmPhrase,
      auditMeta: buildAuditMeta({
        actorUsername,
        moduleSource: 'Phase 2A Lean Schema (P2A-05)',
      }),
    },
    90000
  );
  invalidateBillingSnapshotCache();
  return res;
}

