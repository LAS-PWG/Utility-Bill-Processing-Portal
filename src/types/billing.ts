export const OPERATIONAL_BILLING_TABS = {
  FOR_PROCESS: 'For_Process',
  SOA: 'SOA',
  RFP_REQUEST: 'RFP_Request',
  MIGRATED_BILLS_2025: 'Migrated_Bills_2025',
  ONLINE_PAYMENT: 'Online_Payment',
  CV_OR: 'CV_OR',
  IR_SITE_SUB: 'IR_SiteSub',
  LUT_ACCNTS: 'LUT_Accnts',
  LUT_SITES: 'LUT_Sites',
  LUT_DROPDOWN: 'LUT_Dropdown',
} as const;

export const SOA_ACTIVE_TRANSACTION_TYPES = [
  'Bills',
  'Transfer Fee',
  'Transaction Fee',
  'Recon Fee',
  'Membership Fee',
  'Surcharge',
  'Penalties',
  'SD Update',
  'LBC',
] as const;

export const SOA_CANCELLED_TYPE = 'Cancel';

export function isCancelledSoaType(type: string | undefined): boolean {
  const norm = (type || '').trim().toLowerCase();
  return norm === 'cancel' || norm === 'cancelled' || norm === 'canceled';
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
] as const;

export type DuplicateSourceTab = 'RFP_Request' | 'Migrated_Bills_2025' | 'SOA';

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
  isInOnlinePayment: boolean;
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
  cells: Record<string, string>;
}

export interface OnlinePaymentOverride {
  dueDate?: string;
  totalDue?: string;
  amountBeforeDue?: string;
  payType?: string;
  status?: string;
}

export interface PayMethodLookupEntry {
  payee: string;
  payMethod: string;
}

export interface AccountLookupEntry {
  accountNo: string;
  compositeAccount: string;
  site: string;
  payee: string;
  developer: string;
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
}

export interface BillingWorkspaceSnapshot {
  forProcessAll: ForProcessItem[];
  forProcessQueue: ForProcessItem[];
  forProcessDuplicates: ForProcessItem[];
  soaAll: SoaRecord[];
  soaWithoutRfp: SoaRecord[];
  soaHeaders: string[];
  onlinePaymentRows: OnlinePaymentRecord[];
  onlinePaymentHeaders: string[];
  onlinePaymentTabMissing: boolean;
  onlinePaymentHeadersEmpty: boolean;
  rfpCount: number;
  migratedCount: number;
  duplicateIndex: Map<string, DuplicateMatch[]>;
  accountLookups: AccountLookupEntry[];
  transactionTypes: string[];
  recommendedPayMethodMap: Record<string, string>;
  payMethodLookups: PayMethodLookupEntry[];
  loadedAt: string;
}
