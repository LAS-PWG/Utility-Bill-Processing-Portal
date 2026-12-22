import type { SpecialRuleRecord } from './specialRules';

export const OPERATIONAL_BILLING_TABS = {
  FOR_PROCESS: 'For_Process',
  SOA: 'SOA',
  RFP_REQUEST: 'RFP_Request',
  MIGRATED_BILLS_2026: 'Migrated_Bills_2026',
  ONLINE_PAYMENT: 'Online_Payment',
  ONLINE_REPLENISHMENT: 'Online_Replenishment',
  ONLINE_BORROWED: 'Online_Borrowed',
  CV_OR: 'CV_OR',
  IR_SITE_SUB: 'IR_SiteSub',
  LUT_ACCNTS: 'LUT_Accnts',
  LUT_ACCNT_USAGE: 'LUT_AccntUsage',
  LUT_ACCNT_STATUS: 'LUT_AccntStatus',
  LUT_BILLERS: 'LUT_Billers',
  LUT_SITES: 'LUT_Sites',
  LUT_DROPDOWN: 'LUT_Dropdown',
  SPECIAL_RULES: 'Special_Rules',
} as const;

export const SOA_ACTIVE_TRANSACTION_TYPES = [
  'Bills',
  'Advance Payment',
  'Transfer Fee',
  'Transaction Fee',
  'Recon Fee',
  'Membership Fee',
  'Surcharge',
  'Penalties',
  'SD Update',
  'LBC',
] as const;

export const RFP_ADDITIONAL_FEE_TYPES = [
  'Transfer Fee',
  'Transaction Fee',
  'Recon Fee',
  'Membership Fee',
  'Surcharge',
  'Penalties',
] as const;

export type RfpAdditionalFeeType = (typeof RFP_ADDITIONAL_FEE_TYPES)[number];

export const SOA_CANCELLED_TYPE = 'Cancel';

export function isCancelledSoaType(type: string | undefined): boolean {
  const norm = (type || '').trim().toLowerCase();
  return norm === 'cancel' || norm === 'cancelled' || norm === 'canceled';
}

export function isAdvancePaymentType(type: string | undefined): boolean {
  const norm = (type || '').trim().toLowerCase();
  return /\badvance\b|adv\s*pay|pre-?pay/i.test(norm);
}

/**
 * True when an SOA / RFP transaction type represents an additional fee/charge
 * (Transfer Fee, Transaction Fee, Recon Fee, Membership Fee, Surcharge, Penalties, etc.).
 */
export function isRfpFeeType(type: string | undefined): boolean {
  const norm = (type || '').trim().toLowerCase();
  if (!norm) return false;
  if (
    RFP_ADDITIONAL_FEE_TYPES.some((ft) => ft.toLowerCase() === norm)
  ) {
    return true;
  }
  return /\bfee\b|surcharge|penalt|recon\b|convenience|transfer\s*charge|service\s*charge/i.test(
    norm
  );
}

/**
 * True for active non-bill SOA transaction types that can be connected to a primary bill
 * (Transfer Fee, Transaction Fee, Recon Fee, Membership Fee, Surcharge, Penalties, SD Update, LBC, etc.).
 */
export function isNonBillConnectedSoaType(type: string | undefined): boolean {
  const norm = (type || '').trim().toLowerCase();
  if (!norm) return false;
  if (norm === 'bills' || norm === 'bill') return false;
  if (isCancelledSoaType(norm) || isAdvancePaymentType(norm)) return false;
  return true;
}

export const SOA_ALL_TRANSACTION_TYPES = [
  ...SOA_ACTIVE_TRANSACTION_TYPES,
  SOA_CANCELLED_TYPE,
] as const;

export const SOA_MONTH_OPTIONS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export const SOA_SHEET_HEADERS = [
  'SOA ID',
  'Type',
  'Year',
  'Month',
  'Account No',
  'Payee',
  'Link',
  'Developer',
  'From',
  'To',
  'Due Date',
  'Grace Period',
  'Consumption',
  'Arrear',
  'Current Due',
  'Amount Before Due',
  'Total Due',
] as const;

export const SOA_CONTEST_EXTRA_HEADERS = [
  'Contest Status',
  'Contest Reason',
  'Contested Date',
  'Contested By',
] as const;

export const SOA_ONE_OFF_HEADER = 'Is One-Off' as const;

export const EXTERNAL_OUTBOUND_SPREADSHEET_ID =
  '1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA';

export const EXTERNAL_OUTBOUND_SHEET_NAME = 'Request_Status_Feed';

export const EXTERNAL_OUTBOUND_HEADERS = [
  'Request ID',
  'Account No',
  'Year',
  'Month',
  'Helper',
  'Transaction Type',
  'RFP Number',
  'RFP Date',
  'CV Number',
  'CV Date',
  'Pay Type',
  'Pay Date',
  'Status',
  'Last Updated',
] as const;

export const LEAN_RFP_HEADERS = [
  'Request ID',
  'Account_No',
  'Year',
  'Month',
  'Transaction Type',
  'Biller',
  'Developer',
  'Pay Type',
  'RFP No',
  'RFP Date',
  'RFP Amount',
  'RFP Cancel',
  'RFP Status',
  'CV Number',
  'CV Date',
  'Payment Date',
  'Expected Ebanking',
  'Date Received',
] as const;

export const ONLINE_BORROWED_HEADERS = [
  'Borrow ID',
  'Date Borrowed',
  'Borrower',
  'Source Fund',
  'Purpose',
  'Amount',
  'Status',
  'Amount Returned',
  'Date Returned',
  'Reference / Proof',
  'Remarks',
  'Created By',
  'Updated At',
] as const;

export const DEFAULT_ONLINE_PAYMENT_HEADERS = [
  'SOA ID',
  'Type',
  'Year',
  'Month',
  'Account No',
  'Payee',
  'Developer',
  'Due Date',
  'Amount Before Due',
  'Total Due',
  'Pay Type',
  'Link',
  'Status',
  'Date Added',
  'Added By',
  'Payment Date',
  'Actual Amount Paid',
  'Transaction Fee',
  'Transfer Fee',
  'Source Fund',
  'Channel / Source Fund',
  'Payment Ref / OR',
  'Paid By',
  'Payment Remarks',
  'CoveredPeriods',
] as const;

export type DuplicateSourceTab = 'RFP_Request' | 'Migrated_Bills_2026' | 'SOA';

export interface DuplicateMatch {
  source: DuplicateSourceTab;
  referenceId: string;
  rowIndex: number;
  accountNo: string;
  year: string;
  month: string;
  type: string;
}

export interface ForProcessItem {
  rowIndex: number;
  requestId: string;
  compositeAccount: string;
  driveLink: string;
  accountNo: string;
  site: string;
  payee: string;
  developer: string;
  recommendedPayType: string;
  // Raw sheet display strings (for audit reference)
  rawSubmittedAt: string;
  dateSubmitted: string;
  rawBillMonth: string;
  rawBillYear: string;
  rawCycleFrom: string;
  rawCycleTo: string;
  rawAiDueDate: string;
  rawGracePeriod: string;
  rawConsumption: string;
  rawArrears: string;
  rawCurrentAmount: string;
  rawTotalAmount: string;
  rawAmountBeforeDue: string;
  // Cleaned prefill values (UNREADABLE / NOT ON BILL cleared to "")
  prefillFrom: string; // YYYY-MM-DD or ""
  prefillTo: string; // YYYY-MM-DD or ""
  prefillDueDate: string; // YYYY-MM-DD or ""
  prefillGracePeriod: string; // YYYY-MM-DD or raw or ""
  prefillConsumption: string;
  prefillArrear: string;
  prefillCurrentDue: string;
  prefillAmountBeforeDue: string;
  prefillTotalDue: string;
  // Inferred billing period & default type
  inferredYear: string;
  inferredMonth: string;
  inferredType: string;
  // Diagnostic flags
  unreadableFields: string[];
  hasMathWarning: boolean;
  // Cross-sheet status
  alreadyEncodedSoaId: string | null;
  duplicateMatches: DuplicateMatch[];
}

export type SoaBillingTreatment =
  | 'standard'
  | 'advance_deposit'
  | 'partial_advance'
  | 'full_advance'
  | 'overpayment_credit'
  | 'zero_bill';

export interface SoaBillingTreatmentInfo {
  treatment: SoaBillingTreatment;
  label: string;
  shortLabel: string;
  requiresDisbursement: boolean;
  currentCharge: number;
  arrearAmount: number;
  netPayable: number;
  advanceDepositAmount: number;
  advanceApplied: number;
  creditRemaining: number;
  isContested?: boolean;
  contestReason?: string;
  contestedDate?: string;
  contestedBy?: string;
}

export type SoaLifecycleStatus =
  | 'Cancelled'
  | 'Paid & Liquidated'
  | 'Replenished (Awaiting CV)'
  | 'Paid'
  | 'Cheque Released'
  | 'RFP Processing'
  | 'Paid Online (For Liquidation)'
  | 'Queued Online'
  | 'Settled via Advance'
  | 'Credit Carryover'
  | 'Zero Bill'
  | 'Contested'
  | 'No RFP';

export function isAutoClosedSoaStatus(status: string | undefined): boolean {
  return (
    status === 'Settled via Advance' ||
    status === 'Credit Carryover' ||
    status === 'Zero Bill'
  );
}

export type RfpStage =
  | 'Cancelled'
  | 'Paid & Liquidated'
  | 'Paid'
  | 'Cheque Released'
  | 'Pending CV';

export interface SoaRecord {
  rowIndex: number;
  soaId: string;
  type: string;
  year: string;
  month: string;
  accountNo: string;
  payee: string;
  site: string;
  dateSubmitted: string;
  dateCreated: string;
  link: string;
  developer: string;
  from: string; // normalized YYYY-MM-DD if parseable, else raw
  to: string;
  dueDate: string;
  gracePeriod: string;
  consumption: string;
  arrear: string;
  currentDue: string;
  amountBeforeDue: string;
  totalDue: string;
  recommendedPayType: string;
  isCancelled: boolean;
  hasRfp: boolean;
  matchedRfpRef: string | null;
  matchedCvNo: string | null;
  isInOnlinePayment: boolean;
  onlinePaymentStatus: string;
  lifecycleStatus: SoaLifecycleStatus;
  billingTreatment: SoaBillingTreatment;
  requiresDisbursement: boolean;
  advanceDepositAmount: number;
  advanceApplied: number;
  creditRemaining: number;
  isContested?: boolean;
  contestReason?: string;
  contestedDate?: string;
  contestedBy?: string;
  isOneOff?: boolean;
}

export interface OnlinePaymentRecord {
  rowIndex: number;
  soaId: string;
  type: string;
  year: string;
  month: string;
  accountNo: string;
  payee: string;
  developer: string;
  dueDate: string;
  amountBeforeDue: string;
  totalDue: string;
  payType: string;
  status: string;
  link: string;
  dateAdded: string;
  addedBy: string;
  paymentDate?: string;
  actualAmountPaid?: string;
  transactionFee?: string;
  transferFee?: string;
  sourceFund?: string;
  channelSourceFund?: string;
  paymentRef?: string;
  paidBy?: string;
  paymentRemarks?: string;
  cells: Record<string, string>;
}

export interface OnlinePaymentOverride {
  dueDate?: string;
  totalDue?: string;
  amountBeforeDue?: string;
  payType?: string;
  status?: string;
  targetMonth?: string; // Override target billing month (e.g. single multi-month scan filed under earlier month)
  targetYear?: string;
  coveredPeriods?: string[]; // All covered billing periods (e.g. ["September 2026", "October 2026", "November 2026"])
  paymentDate?: string;
  actualAmountPaid?: string;
  transactionFee?: string;
  transferFee?: string;
  paymentRef?: string;
  paidBy?: string;
}

export interface RfpRecord {
  rowIndex: number;
  requestId: string; // Links to SOA ID
  accountNo: string;
  year: string;
  month: string;
  transactionType: string;
  accountStatus: string;
  biller: string;
  site: string;
  developer: string;
  rfpCategory: string; // Col J 'Type' (e.g. 'Regular' vs 'Online Liquidation')
  submitted: string;
  link: string;
  dateFrom: string;
  dateTo: string;
  dueDate: string;
  consumption: string;
  payType: string;
  rfpNo: string;
  rfpDate: string;
  rfpAmount: string;
  rfpCancel: string;
  rfpStatus: string;
  cvNumber: string;
  cvDate: string;
  cvReceivedDate: string;
  paymentDate: string;
  expectedEbanking: string;
  isCancelled: boolean;
  isOnlineLiquidation: boolean;
}

export interface CvOrRecord {
  rowIndex: number;
  developer: string;
  rfpNo: string;
  cvNo: string;
  cvDate: string;
  receiptType: string;
  receiptDate: string;
  accountNo: string;
  receiptNo: string;
  amount: string;
}

export interface MigratedBillRecord {
  rowIndex: number;
  referenceId: string;
  accountNo: string;
  year: string;
  month: string;
  type: string;
  biller: string;
  site: string;
  developer: string;
  consumption: string;
  amount: string;
  rfpNo: string;
  cvNo: string;
  status: string;
  // Flat migrated historical fields (Code.gs v2.6.0)
  legacyRow?: string;
  migrationStatus?: string;
  feeAllocationMode?: string;
  cvMatchQuality?: string;
  migrationNotes?: string;
  dateSubmitted?: string;
  dateFrom?: string;
  dateTo?: string;
  dueDate?: string;
  link?: string;
  payType?: string;
  rfpDate?: string;
  rfpAmount?: string;
  rfpCancel?: string;
  expectedEbanking?: string;
  cvDate?: string;
  cvReceivedDate?: string;
  paymentDate?: string;
  orSummary?: string;
  orCount?: number;
  receiptTypes?: string;
  isCancelled?: boolean;
  isDuplicateSuperseded?: boolean;
  isPromotedToLive?: boolean;
}

export interface RfpBatchGroup {
  groupKey: string;
  rfpNo: string;
  rfpDate: string;
  developer: string;
  billerSummary: string;
  payType: string;
  isOnlineLiquidation: boolean;
  isCancelled: boolean;
  isMultiAccount: boolean;
  accountCount: number;
  totalAmount: number;
  cvNumber: string;
  cvDate: string;
  cvReceivedDate: string;
  paymentDate: string;
  expectedEbanking: string;
  cancelReason: string;
  stage: RfpStage;
  rows: RfpRecord[];
  orReceipts: CvOrRecord[];
  /** Cancelled RFP number(s) that this active RFP replaced (via Transfer or SOA re-processing). */
  replacedCancelledRfpNos?: string[];
}

export interface TransferRfpTargetInput {
  rfpNo: string;
  rfpDate: string; // YYYY-MM-DD
  payType: string;
  expectedEbanking?: string;
  lines: CreateRfpLineInput[];
}

export interface AccountLedgerRow {
  id: string;
  source: 'Migrated_Bills_2026' | 'SOA' | 'RFP_Request';
  year: string;
  month: string;
  sortKey: number;
  periodLabel: string;
  cycleFrom: string;
  cycleTo: string;
  dueDate: string;
  siteSubDate: string;
  consumption: string;
  amount: string;
  rfpNo: string;
  rfpDate: string;
  cvNo: string;
  cvDate: string;
  paymentDate: string;
  orSummary: string;
  status: string;
  isCurrentTarget?: boolean;
  // Detailed RFP, CV & Payment metadata for Account Ledger Report
  soaId?: string;
  transactionType?: string;
  biller?: string;
  site?: string;
  developer?: string;
  rfpCategory?: string;
  payType?: string;
  rfpAmount?: string;
  rfpStatus?: string;
  expectedEbanking?: string;
  cvReceivedDate?: string;
  orReceipts?: CvOrRecord[];
  onlinePaymentStatus?: string;
  onlinePaymentDateAdded?: string;
  onlinePayType?: string;
  isOnlineLiquidation?: boolean;
  isCancelled?: boolean;
  cancelReason?: string;
  link?: string;
  // Advance payment, credit carryover & zero-bill tracking
  currentCharge?: string;
  arrearAmount?: string;
  billingTreatment?: SoaBillingTreatment;
  advanceDeposit?: number;
  advanceApplied?: number;
  creditRemaining?: number;
  runningAdvanceBalance?: number;
}

export interface AccountAdvanceSummary {
  totalAdvanceDeposited: number;
  totalAdvanceApplied: number;
  currentAdvanceBalance: number;
  hasAdvanceActivity: boolean;
  advanceDepositCount: number;
  partialAdvanceCount: number;
  fullAdvanceCount: number;
  overpaymentCount: number;
  zeroBillCount: number;
  latestCreditSource: string;
}

export interface AttachedRfpFeeInput {
  id: string;
  type: string;
  amount: string;
  /** Set when linking an already-existing non-bill SOA row from the SOA tab */
  existingSoaId?: string;
  existingSoaRowIndex?: number;
  /** True when checked inside Online Payment -> RFP modal so a new SOA row is created automatically */
  createNewSoa?: boolean;
  link?: string;
  submitted?: string;
  dueDate?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface CreateRfpLineInput {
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
  rfpFormatId?: string;
  onlinePaymentRowIndex?: number;
  priorOnlineStatus?: string;
  unpaidOverrideReason?: string;
  onlineReceipt?: EncodeOrEntryInput;
  attachedFees?: AttachedRfpFeeInput[];
}

export interface CreateRfpPayload {
  rfpNo: string;
  rfpDate: string;
  payType: string;
  sourceKind: 'soa_regular' | 'online_liquidation';
  expectedEbanking?: string;
  onlinePaymentReceiptRef?: string;
  lines: CreateRfpLineInput[];
}

export interface EncodeOrEntryInput {
  accountNo: string;
  receiptType: string;
  receiptNo: string;
  receiptDate: string;
  amount: string;
}

export interface PayMethodLookupEntry {
  payee: string;
  payMethod: string;
}

export interface RfpFormatTemplate {
  id: string;
  label: string;
  categoryHint: 'electricity' | 'water' | 'streetlights' | 'general';
  template: string;
}

export interface EBankingLookupEntry {
  remark: string;
  accountName: string;
  accountNo: string;
}

export interface AccountLookupEntry {
  accountNo: string;
  compositeAccount: string;
  site: string;
  payee: string;
  developer: string;
  accntId?: string;
  accountNoAlt?: string;
  accountType?: string;
  group?: string;
  serviceRate?: string;
  usedFor?: string;
  status?: string;
  linkedAccountNos?: string[];
}

export interface SiteLookupEntry {
  siteCode: string;
  siteName: string;
  developer: string;
}

export interface MasterAccountSnapshotRow {
  rowIndex: number;
  date: string;
  accntId: string;
  type: string; // POWER | WATER
  group: string; // SME Type
  area: string;
  site: string;
  smeType: string; // Col G: SME COMPANY USE ELECTRICITY | SME COMPANY USE WATER | SME STREETLIGHTS
  biller: string;
  modifier: string; // Service Rate
  accountRef: string;
  accountNo: string;
  accountNoAlt: string;
  status: string;
  user: string;
}

export interface AccountUsageEntry {
  rowIndex: number;
  date: string;
  accntId: string;
  accountNo: string;
  usedFor: string;
  location: string;
}

export interface AccountStatusEntry {
  rowIndex: number;
  date: string;
  accountNo: string;
  status: string;
  accntId: string;
  remarks: string;
  user: string;
}

export interface MasterAccountRecord {
  accntId: string;
  currentAccountNo: string;
  currentAccountNoAlt: string;
  accountRef: string;
  utilityType: string; // POWER | WATER
  group: string; // SME Type
  area: string;
  site: string;
  developer: string;
  smeType?: string;
  biller: string;
  modifier: string; // Service Rate
  currentUsedFor: string;
  currentLocation: string;
  currentStatus: string;
  lastUpdatedDate: string;
  lastUpdatedBy: string;
  hasAccountNumberChange: boolean;
  linkedAccountNos: string[]; // all historical & current AccountNo + AccountNoAlt values
  previousAccountNos: string[]; // historical AccountNo values distinct from currentAccountNo
  snapshots: MasterAccountSnapshotRow[]; // newest first
  usageHistory: AccountUsageEntry[]; // newest first
  statusHistory: AccountStatusEntry[]; // newest first
  // Adaptive cadence computed from actual submitted bills (SOA / For_Process / Migrated_Bills_2026)
  adaptiveDueDay: number | null;
  adaptiveLastBillPeriod: string;
  adaptiveBillCount: number;
}

export interface BillerRecord {
  rowIndex: number;
  billerId: string;
  billerCode: string;
  billerName: string;
  legalPayeeName: string;
  utilityType: string; // POWER | WATER | TELCO | OTHER
  defaultPayType: string;
  defaultRfpFormat: string;
  aliases: string[];
  paymentNotes: string;
  status: string; // ACTIVE | INACTIVE
  updatedAt: string;
  updatedBy: string;
}

export interface SoaFormValues {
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
  gracePeriod: string;
  consumption: string;
  arrear: string;
  currentDue: string;
  amountBeforeDue: string;
  totalDue: string;
  isOneOff?: boolean;
}

export interface Phase2SchemaInspection {
  inspectedAt: string;
  forProcess: {
    maxRows: number;
    maxCols: number;
    populatedRows: number;
    totalCells: number;
    reclaimableCells: number;
    recommendedTargetRows: number;
  };
  soa: {
    rowCount: number;
    colCount: number;
    hasPayeeCol: boolean;
    hasSiteCol: boolean;
    hasOneOffCol: boolean;
    blankPayeeCount: number;
    blankSiteCount: number;
  };
  rfpRequest: {
    rowCount: number;
    colCount: number;
    formulaCellCount: number;
    droppableColumnsPresent: string[];
    isAlreadyLean: boolean;
  };
  onlinePayment: {
    rowCount: number;
    colCount: number;
    hasDuplicateChannelCol: boolean;
    droppableColumnsPresent: string[];
    isAlreadyLean: boolean;
  };
  internalOutbound: {
    exists: boolean;
    sheetName: string;
    rowCount: number;
    colCount: number;
  };
  externalOutbound: {
    spreadsheetId: string;
    accessible: boolean;
    error?: string;
    exists: boolean;
    sheetName: string;
    rowCount: number;
    colCount: number;
  };
}

export interface ExternalOutboundSyncResult {
  synced: boolean;
  spreadsheetId: string;
  sheetName: string;
  rowCount: number;
  updatedCount: number;
  appendedCount: number;
  unchangedCount: number;
  retiredCount: number;
  syncedAt: string;
}

export const DEFAULT_CV_OR_HEADERS = [
  'Developer',
  'RFP No',
  'CV No',
  'CV Date',
  'Receipt Type',
  'Receipt Date',
] as const;

export const DEFAULT_RFP_HEADERS = [
  'Request ID',
  'Account_No',
  'Year',
  'Month',
  'Transaction Type',
  'Account Status',
  'Biller',
  'Site',
  'Developer',
  'Type',
  'Submitted',
  'Link',
  'View',
  'Date From',
  'Date To',
  'Due Date',
  'Consumption',
  'Pay Type',
  'RFP No',
  'RFP Date',
  'RFP Amount',
  'RFP Cancel',
  'RFP Status',
  'Bill Code',
  'RFP Code',
  'CV Number',
  'CV Date',
  'Payment Date',
  'Expected Ebanking',
  'Duplicate',
  'Multiple',
  'Date Received',
] as const;

export interface BillingWorkspaceSnapshot {
  forProcessAll: ForProcessItem[];
  forProcessQueue: ForProcessItem[];
  forProcessDuplicates: ForProcessItem[];
  soaAll: SoaRecord[];
  soaWithoutRfp: SoaRecord[];
  soaHeaders: string[];
  onlinePaymentRows: OnlinePaymentRecord[];
  onlinePaymentHeaders: string[];
  onlineReplenishmentRows: OnlineReplenishmentRecord[];
  onlinePaymentTabMissing: boolean;
  onlinePaymentHeadersEmpty: boolean;
  rfpAll: RfpRecord[];
  rfpGroups: RfpBatchGroup[];
  rfpHeaders: string[];
  cvOrAll: CvOrRecord[];
  cvOrHeaders: string[];
  migratedAll: MigratedBillRecord[];
  rfpCount: number;
  migratedCount: number;
  duplicateIndex: Map<string, DuplicateMatch[]>;
  accountLookups: AccountLookupEntry[];
  masterAccounts: MasterAccountRecord[];
  billers: BillerRecord[];
  siteLookups: SiteLookupEntry[];
  accountEquivalenceMap: Map<string, Set<string>>;
  transactionTypes: string[];
  recommendedPayMethodMap: Record<string, string>;
  payMethodLookups: PayMethodLookupEntry[];
  rfpFormatTemplates: RfpFormatTemplate[];
  ebankingLookups: EBankingLookupEntry[];
  specialRules: SpecialRuleRecord[];
  loadedAt: string;
}

export type LegacyFeeAllocationMode = 'EQUAL_SPLIT' | 'PRIMARY_ACCOUNT';

export interface LegacySourceColumnProfile {
  colIndex: number;
  colLetter: string;
  header: string;
  isHiddenColumn: boolean;
  formulaRatePct: number;
  nonEmptyRatePct: number;
  errorCellCountInSample: number;
  isLikelyFiller: boolean;
  sampleValues: string[];
}

export interface LegacySheetProfile {
  found: boolean;
  label?: string;
  name?: string;
  headerRowNumber?: number;
  sheetLastRow?: number;
  effectiveLastRow?: number;
  populatedRows?: number;
  totalColumns?: number;
  hiddenColumnsCount?: number;
  likelyFillerColumnsCount?: number;
  columns?: LegacySourceColumnProfile[];
  sampleRows?: Array<Record<string, string | number>>;
}

export interface LegacySourceInspectionReport {
  inspectedAt: string;
  sourceSpreadsheetId: string;
  sourceSpreadsheetTitle: string;
  tabCount: number;
  tabs: Array<{
    name: string;
    isHiddenSheet: boolean;
    maxRows: number;
    maxCols: number;
    lastRow: number;
    lastCol: number;
    frozenRows: number;
    frozenCols: number;
  }>;
  rfpRequest: LegacySheetProfile;
  rfpDiagnostics: {
    nonEmptyDataRows: number;
    distinctRfpCount: number;
    cancelledRowCount: number;
    nonSoaFeeCandidateCount: number;
    mappedKeyColumns: Record<string, string>;
  } | null;
  cvOr: LegacySheetProfile;
  cvOrDiagnostics: {
    nonEmptyRows: number;
    distinctRfpCount: number;
    exactDuplicateRows: number;
    blankRfpRows: number;
    multiCvConflictRfps: number;
  } | null;
  dataBase: LegacySheetProfile;
}

export interface LegacyMigrationDryRunResult {
  dryRunCompletedAt: string;
  feeAllocationMode: LegacyFeeAllocationMode;
  stageSheetName: string;
  auditSheetName: string;
  totalStagedRows: number;
  proceededRows: number;
  cancelledRows: number;
  duplicateSupersededRows: number;
  needsReviewRows: number;
  cvOrMatchedRows: number;
  cvOrStats: {
    totalRows: number;
    duplicatesRemoved: number;
    conflicts: number;
    orphans: number;
  };
  orphanCvOrRfps: number;
  feeStats: {
    sourceFeeRows: number;
    generatedFeeRows: number;
    orphanFeeRows: number;
  };
  auditFindingCount: number;
  monthlyReconciliation: Array<{
    month: string;
    migratedActiveTotal: number;
    dataBaseSummaryTotal: number;
    variance: number;
  }>;
}

export interface LegacyMigrationCommitResult {
  committed: boolean;
  archiveSheetName: string;
  committedRows: number;
  committedAt: string;
  auditWarning?: string;
}

export interface ClearMigratedArchiveResult {
  cleared: boolean;
  archiveSheetName: string;
  clearedRows: number;
  removedStagingTabs: string[];
  clearedAt: string;
  auditWarning?: string;
}

export type WipeableTestTab = 'SOA' | 'Online_Payment' | 'RFP_Request' | 'CV_OR';

export interface WipeOperationalTestDataResult {
  wiped: boolean;
  tabResults: Array<{
    sheetName: string;
    found: boolean;
    clearedRows: number;
    preservedFormulas: boolean;
  }>;
  totalClearedRows: number;
  clearedSandboxTabs: string[];
  revertedPromotedRows: number;
  wipedAt: string;
  auditWarning?: string;
}

export type TransitoryCutoverBucket =
  | 'no_rfp'
  | 'prf_no_rfp'
  | 'rfp_no_cv_or'
  | 'promoted';

export interface TransitoryCutoverItem {
  record: MigratedBillRecord;
  bucket: TransitoryCutoverBucket;
  isPrf: boolean;
  hasRfp: boolean;
  hasCv: boolean;
  hasOr: boolean;
  missingCv: boolean;
  missingOr: boolean;
  suggestedSoaId: string;
  targetTabs: Array<'SOA' | 'Online_Payment' | 'RFP_Request'>;
  targetLabel: string;
}

export interface TransitorySandboxRow {
  rowIndex: number;
  migratedRow: number;
  bucket: string;
  cutoverBatchId: string;
  stagedAt: string;
  stagedBy: string;
  record: Record<string, string>;
}

export interface TransitorySandboxSnapshot {
  soaRows: TransitorySandboxRow[];
  onlinePaymentRows: TransitorySandboxRow[];
  rfpRows: TransitorySandboxRow[];
  stagedMigratedRows: number[];
  counts: {
    soa: number;
    onlinePayment: number;
    rfp: number;
    uniqueMigratedRows: number;
  };
  loadedAt: string;
}

export interface TransitoryCutoverWriteItem {
  migratedRow: number;
  bucket: TransitoryCutoverBucket;
  soaId: string;
  soaRecord?: Record<string, string | number>;
  onlinePaymentRecord?: Record<string, string | number>;
  rfpRecord?: Record<string, string | number>;
}

export interface TransitoryStageResult {
  batchId: string;
  stagedCount: number;
  skippedAlreadyStagedCount: number;
  countsByTab: {
    soa: number;
    onlinePayment: number;
    rfp: number;
  };
  stagedAt: string;
}

export interface TransitoryClearSandboxResult {
  cleared: boolean;
  removedRowsTotal: number;
  affectedTabs: string[];
  deletedTabs: boolean;
  clearedAt: string;
}

export interface TransitoryPromoteResult {
  promoted: boolean;
  batchId: string;
  promotedCount: number;
  skippedAlreadyPromotedCount: number;
  countsByTab: {
    soa: number;
    onlinePayment: number;
    rfp: number;
  };
  taggedMigratedRows: number[];
  promotedAt: string;
  auditWarning?: string;
}

export interface AccountMigrationMatchedItem {
  dbRowIndex: number;
  accountNo: string;
  accountNoAlt: string;
  utilityType: string;
  group: string;
  site: string;
  developer: string;
  smeType?: string;
  block: string;
  lot: string;
  location: string;
  biller: string;
  modifier: string;
  usedFor: string;
  dbStatus: string;
  rfpStatus: string;
  resolvedStatus: string;
  dateActive: string;
  dateInactive: string;
  rfpCount: number;
  latestRfpNo: string;
  latestRfpDate: string;
  hasStatusConflict: boolean;
}

export interface AccountMigrationSuggestedMatch {
  dbRowIndex: number;
  accountNo: string;
  accountNoAlt: string;
  usedFor: string;
  status: string;
}

export interface AccountMigrationRfpOnlyItem {
  accountNo: string;
  utilityType: string;
  group: string;
  site: string;
  developer: string;
  biller: string;
  status: string;
  rfpCount: number;
  latestRfpNo: string;
  latestRfpDate: string;
  latestPeriod: string;
  verifiedInMigratedSoa?: boolean;
  suggestedMatches: AccountMigrationSuggestedMatch[];
}

export interface AccountMigrationDatabaseOnlyItem {
  dbRowIndex: number;
  accountNo: string;
  accountNoAlt: string;
  utilityType: string;
  group: string;
  site: string;
  developer: string;
  smeType?: string;
  block: string;
  lot: string;
  location: string;
  biller: string;
  modifier: string;
  usedFor: string;
  status: string;
  dateActive: string;
  dateInactive: string;
}

export interface AccountMigrationBillerCandidate {
  billerId: string;
  billerCode: string;
  billerName: string;
  legalPayeeName: string;
  utilityType: string;
  defaultPayType: string;
  defaultRfpFormat: string;
  aliases: string[];
  accountCount: number;
}

export interface AccountMigrationInspectResult {
  inspectedAt: string;
  existingCounts: {
    lutAccnts: number;
    lutBillers: number;
  };
  counts: {
    databaseTotal: number;
    rfpDistinctTotal: number;
    matchedWorking: number;
    rfpOnlyCandidates: number;
    databaseOnlyHistorical: number;
    billerCandidates: number;
    filteredNonAccountCount?: number;
  };
  filteredNonAccountSamples?: string[];
  matchedWorking: AccountMigrationMatchedItem[];
  rfpOnlyCandidates: AccountMigrationRfpOnlyItem[];
  databaseOnlyHistorical: AccountMigrationDatabaseOnlyItem[];
  billerCandidates: AccountMigrationBillerCandidate[];
}

export interface AccountMigrationStageResult {
  staged: boolean;
  stagedAt: string;
  tabs: {
    billers: string;
    accounts: string;
    usage: string;
    status: string;
  };
  counts: {
    billers: number;
    accounts: number;
    usage: number;
    status: number;
  };
}

export interface AccountMigrationCommitResult {
  committed: boolean;
  committedAt: string;
  counts: {
    billers: number;
    accounts: number;
    usage: number;
    status: number;
  };
  auditWarning?: string;
}

export interface AccountMigrationClearStageResult {
  cleared: boolean;
  removedTabs: string[];
}

/* ==================== BIDIRECTIONAL PRF COMPATIBILITY ADAPTER (v1.10.0) ==================== */

export interface OnlineReplenishmentRecord {
  rowIndex: number;
  rfpKey: string; // Developer-RFPNo
  developer: string;
  rfpNo: string;
  rfpDate: string;
  accountCount: number;
  coveredLines: string[]; // Month_Year_AccountNo
  rfpTotalAmount: number;
  onlinePaidPrincipal: number;
  onlinePaidFees: number;
  varianceAmount: number;
  checkStatus: 'VERIFIED' | 'VARIANCE' | 'UNPAID_LINE' | 'MISSING_LINE' | 'CANCELLED' | string;
  replenishmentStatus:
    | 'For Replenishment'
    | 'Replenished'
    | 'Cancelled (RFP Voided)'
    | 'Alert (Cancelled After Replenished)'
    | string;
  dateReplenished: string;
  expectedDate: string;
  syncSource: string;
  remarks: string;
  updatedAt: string;
  sourceFund?: string;
}

export interface PrfInboundPaidRow {
  helper: string; // Month_Year_AccountNo
  month: string;
  year: string;
  accountNo: string;
  payee: string;
  amount: string;
  dueDate: string;
  paymentDate: string;
  remarks: string;
  userEmail: string;
  transactionFee: string;
  transferFees: string;
  developer: string;
  channel: string;
  sourceFund: string;
  totalWithFees: string;
  rfpNo: string;
  rfpDate: string;
  forRfpStatus: string;
}

export interface PrfInboundLiquidationRow {
  rfpKey: string; // Developer-RFPNo
  rfpNo: string;
  rfpDate: string;
  amount: string;
  expectedDate: string;
  dateReceived: string;
  remarks: string;
  userEmail: string;
}

export interface PrfInboundBridgeSnapshot {
  loadedAt: string;
  sourceSpreadsheetId: string;
  sourceTitle: string;
  counts: {
    toPayTotal: number;
    paidOnlineCount: number;
    liquidationTotal: number;
    replenishedCount: number;
    glTrackerCount?: number;
  };
  paidRows: PrfInboundPaidRow[];
  liquidationRows: PrfInboundLiquidationRow[];
  glTrackerRows?: GlTrackerRecord[];
}

/* ==================== ONLINE PAYMENT DESK & GL_TRACKER (v1.22.0) ==================== */

export type OnlineDeskRoleScope = 'online_payer' | 'liquidation_gl' | 'accounting_view' | 'all';

export interface OnlineDeskAccessRecord {
  rowIndex: number;
  accessId: string;
  picName: string;
  roleScope: OnlineDeskRoleScope;
  token: string;
  status: 'active' | 'revoked';
  createdAt: string;
  createdBy: string;
  lastUsedAt: string;
  notes: string;
}

export interface GlTrackerRecord {
  rowIndex?: number;
  dateChecked: string;
  rfpKey: string; // Developer-RFPNo
  glDate: string;
  glStatus: string;
  encodedBy: string;
}

export const SOURCE_FUND_PRESETS = [
  'EO Funds',
  'Rej GCash',
  'E Louie',
] as const;

export const EARLY_CUTOFF_PAYEES_2D = [
  'MWPV South Luzon Water Corp',
  'City of San Fernando Water District',
  'Teresa Water District',
] as const;

export const DESK_ADDON_FEE_TYPES = [
  'Transaction Fee',
  'Transfer Fee',
  'Surcharge',
  'Penalties',
  'Recon Fee',
  'Membership Fee',
] as const;

export const GL_STATUS_PRESETS = [
  'RECEIVED - ACCTNG',
  'RECEIVED BY ACCNT STAFF',
  'PROCESSING SCHEDULE',
  'CASH SECTION',
  'FOR BANK CREDIT',
  'CREDITED / REPLENISHED',
  'ON HOLD / FOR CLARIFICATION',
  'RETURNED',
  'NOT SUBMITTED',
  'CANCELLED',
] as const;

export interface OnlineDeskPicProfile {
  accessId: string;
  picName: string;
  roleScope: OnlineDeskRoleScope;
}

export type OnlineBorrowedStatus = 'Borrowed' | 'Partial' | 'Returned';

export interface OnlineBorrowedRecord {
  rowIndex: number;
  borrowId: string;
  dateBorrowed: string;
  borrower: string;
  sourceFund: string;
  purpose: string;
  amount: string;
  status: string;
  amountReturned: string;
  dateReturned: string;
  reference: string;
  remarks: string;
  createdBy: string;
  updatedAt: string;
}

export interface OnlineBorrowedSaveInput {
  rowIndex?: number;
  borrowId?: string;
  dateBorrowed: string;
  borrower: string;
  sourceFund: string;
  purpose: string;
  amount: string | number;
  status?: string;
  amountReturned?: string | number;
  dateReturned?: string;
  reference?: string;
  remarks?: string;
  createdBy?: string;
}

export interface OnlineDeskWorkspaceData {
  loadedAt: string;
  pic: OnlineDeskPicProfile;
  onlinePaymentRows: OnlinePaymentRecord[];
  onlineRfpGroups: RfpBatchGroup[];
  onlineReplenishmentRows: OnlineReplenishmentRecord[];
  glTrackerRows: GlTrackerRecord[];
  borrowedRows: OnlineBorrowedRecord[];
  soaById: Record<string, {
    soaId: string;
    type: string;
    accountNo: string;
    payee: string;
    site: string;
    developer: string;
    year: string;
    month: string;
    dueDate: string;
    gracePeriod: string;
    arrear: string;
    currentDue: string;
    amountBeforeDue: string;
    totalDue: string;
    link: string;
    consumption: string;
    dateFrom: string;
    dateTo: string;
    isContested?: boolean;
    contestReason?: string;
  }>;
  activeRfpSoaIds: Set<string>;
}

export interface TwoLevelRfpCheckLine {
  accountNo: string;
  month: string;
  year: string;
  helperKey: string; // Month_Year_AccountNo
  rfpAmount: number;
  matchedPaidRow: PrfInboundPaidRow | null;
  onlinePaidPrincipal: number;
  onlinePaidFees: number;
  isPaidOnline: boolean;
  lineVariance: number;
}

export interface TwoLevelRfpCheckResult {
  rfpKey: string; // Developer-RFPNo
  developer: string;
  rfpNo: string;
  rfpDate: string;
  isCancelled: boolean;
  cvReleased: boolean;
  cvNo: string;
  cvDate: string;
  lines: TwoLevelRfpCheckLine[];
  unpaidLinesCount: number;
  rfpTotalAmount: number;
  onlinePaidPrincipal: number;
  onlinePaidFees: number;
  varianceAmount: number;
  checkStatus: 'VERIFIED' | 'VARIANCE' | 'UNPAID_LINE' | 'CANCELLED';
  externalLiquidation: PrfInboundLiquidationRow | null;
  portalReplenishment: OnlineReplenishmentRecord | null;
  effectiveReplenishmentStatus:
    | 'For Replenishment'
    | 'Replenished'
    | 'Cancelled (RFP Voided)'
    | 'Alert (Cancelled After Replenished)';
  effectiveDateReplenished: string;
  effectiveExpectedDate: string;
}
