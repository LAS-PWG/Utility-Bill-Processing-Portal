import {
  BillingWorkspaceSnapshot,
  GlTrackerRecord,
  OnlineBorrowedRecord,
  OnlineBorrowedSaveInput,
  OnlineDeskAccessRecord,
  OnlineDeskRoleScope,
  OnlineDeskWorkspaceData,
  OnlinePaymentRecord,
  OnlineReplenishmentRecord,
  PrfInboundBridgeSnapshot,
  RfpBatchGroup,
  RfpRecord,
} from '../types/billing';
import {
  DatabaseConfig,
  DEFAULT_OPERATIONAL_SPREADSHEET_ID,
} from './sheetsDatabase';
import {
  addBusinessDaysIso,
  fetchPrfInboundBridge,
  normalizeAccountKey,
  normalizeAccountSearchDigits,
  normalizeMonthName,
  normalizeYearValue,
  parseMoneyNumber,
  parseSheetDateToIso,
} from './billingService';

export type OnlineDeskTab = 'to_pay' | 'for_rfp' | 'liquidation_gl' | 'borrowed' | 'losses' | 'gcash';

export interface GlStatusFlagInfo {
  isCritical: boolean;
  criticalReason: 'No GL Status' | 'Returned' | 'Cancelled' | 'Not Submitted' | null;
}

export function classifyGlStatusFlag(glStatus: string | null | undefined): GlStatusFlagInfo {
  const s = String(glStatus || '').trim();
  if (!s) {
    return { isCritical: true, criticalReason: 'No GL Status' };
  }
  if (/\breturn(ed)?\b/i.test(s)) {
    return { isCritical: true, criticalReason: 'Returned' };
  }
  if (/\bcancel(led|ed)?\b/i.test(s)) {
    return { isCritical: true, criticalReason: 'Cancelled' };
  }
  if (/\bnot\s*submitted\b|\bunsubmitted\b/i.test(s)) {
    return { isCritical: true, criticalReason: 'Not Submitted' };
  }
  return { isCritical: false, criticalReason: null };
}

export function normalizeGlRfpKey(raw: string): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s*[-_]\s*/g, '-')
    .replace(/\s+/g, '');
}

export function extractBareRfpNo(raw: string): string {
  const norm = normalizeGlRfpKey(raw);
  if (!norm) return '';
  // If key starts with a non-numeric developer prefix like "tnadc-2026-08-0001234", strip the leading developer segment
  const m = /^[a-z][a-z0-9]*-(.+)$/.exec(norm);
  return m ? m[1] : norm;
}

const REQUEST_TIMEOUT_MS = 45000;

async function postBridgeJson<T>(
  appsScriptUrl: string,
  payload: Record<string, unknown>
): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(appsScriptUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: { ok?: boolean; data?: T; error?: string };
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error(
        'Unexpected response from Apps Script bridge. Ensure Code.gs v2.13.0+ is deployed as a New Version.'
      );
    }
    if (!parsed.ok) {
      throw new Error(parsed.error || 'Apps Script request failed.');
    }
    return parsed.data as T;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Request timed out after 45s. Please try again.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

/* ==================== ADMIN ONLINE DESK ACCESS MANAGEMENT ==================== */

export function buildOnlineDeskUrl(token: string): string {
  const rawBase = (import.meta.env.BASE_URL || '/').trim();
  const basePath =
    rawBase === '.' || rawBase === './' || rawBase === '/'
      ? ''
      : rawBase.replace(/\/+$/, '');
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}${basePath}/online-desk.html?k=${encodeURIComponent(token)}`;
}

export async function listOnlineDeskAccess(
  dbConfig: DatabaseConfig
): Promise<OnlineDeskAccessRecord[]> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Apps Script bridge URL is required.');
  }
  return postBridgeJson<OnlineDeskAccessRecord[]>(dbConfig.appsScriptUrl, {
    action: 'deskAccessList',
    spreadsheetId: dbConfig.spreadsheetId,
  });
}

export async function createOnlineDeskAccess(
  dbConfig: DatabaseConfig,
  params: {
    picName: string;
    roleScope: OnlineDeskRoleScope;
    notes?: string;
    actorUsername: string;
  }
): Promise<OnlineDeskAccessRecord> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Apps Script bridge URL is required.');
  }
  return postBridgeJson<OnlineDeskAccessRecord>(dbConfig.appsScriptUrl, {
    action: 'deskAccessCreate',
    spreadsheetId: dbConfig.spreadsheetId,
    picName: params.picName,
    roleScope: params.roleScope,
    notes: params.notes || '',
    createdBy: params.actorUsername,
    auditMeta: {
      actorUsername: params.actorUsername,
      moduleSource: 'Admin Console (Online Desk Access)',
    },
  });
}

export async function updateOnlineDeskAccess(
  dbConfig: DatabaseConfig,
  params: {
    accessId: string;
    picName?: string;
    roleScope?: OnlineDeskRoleScope;
    status?: 'active' | 'revoked';
    notes?: string;
    actorUsername: string;
  }
): Promise<OnlineDeskAccessRecord> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Apps Script bridge URL is required.');
  }
  return postBridgeJson<OnlineDeskAccessRecord>(dbConfig.appsScriptUrl, {
    action: 'deskAccessUpdate',
    spreadsheetId: dbConfig.spreadsheetId,
    accessId: params.accessId,
    picName: params.picName,
    roleScope: params.roleScope,
    status: params.status,
    notes: params.notes,
    auditMeta: {
      actorUsername: params.actorUsername,
      moduleSource: 'Admin Console (Online Desk Access)',
    },
  });
}

export async function rotateOnlineDeskAccessToken(
  dbConfig: DatabaseConfig,
  accessId: string,
  actorUsername: string
): Promise<OnlineDeskAccessRecord> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Apps Script bridge URL is required.');
  }
  return postBridgeJson<OnlineDeskAccessRecord>(dbConfig.appsScriptUrl, {
    action: 'deskAccessRotateToken',
    spreadsheetId: dbConfig.spreadsheetId,
    accessId,
    auditMeta: {
      actorUsername,
      moduleSource: 'Admin Console (Online Desk Access)',
    },
  });
}

/* ==================== STANDALONE ONLINE PAYMENT DESK RUNTIME ==================== */

interface RawSheetTable {
  headers: string[];
  rows: Array<{ rowIndex: number; values: string[]; links?: Record<number, string> }>;
}

function makeHeaderIndex(headers: string[]): Map<string, number> {
  const map = new Map<string, number>();
  headers.forEach((h, idx) => {
    const k = String(h || '').trim().toLowerCase();
    if (k && !map.has(k)) map.set(k, idx);
  });
  return map;
}

function getVal(
  row: { values: string[]; links?: Record<number, string> },
  hIdx: Map<string, number>,
  aliases: string[],
  preferLink = false
): string {
  for (const a of aliases) {
    const idx = hIdx.get(a.toLowerCase());
    if (idx !== undefined) {
      if (preferLink && row.links && row.links[idx]) {
        return String(row.links[idx]).trim();
      }
      const v = String(row.values[idx] ?? '').trim();
      if (v) return v;
    }
  }
  return '';
}

function formatIsoToSheetDate(isoOrRaw: string): string {
  const iso = parseSheetDateToIso(isoOrRaw);
  if (!iso) return isoOrRaw.trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${Number(m[2])}/${Number(m[3])}/${m[1]}`;
}

function parseGlTrackerTable(table?: RawSheetTable): GlTrackerRecord[] {
  if (!table || !Array.isArray(table.rows)) return [];
  const h = makeHeaderIndex(table.headers || []);
  const out: GlTrackerRecord[] = [];
  for (const r of table.rows) {
    const pos = (i: number) => String(r.values[i] ?? '').trim();
    const dateChecked =
      getVal(r, h, ['Date', 'Date Checked', 'Checked Date']) || pos(0);
    const rfpKey =
      getVal(r, h, ['RFP', 'RFP Key', 'RfpKey', 'RFP No', 'RFP No.', 'RFPHelper']) || pos(1);
    const glDate =
      getVal(r, h, ['GL Date', 'Milestone Date']) || pos(2);
    const glStatus =
      getVal(r, h, ['GL Status', 'Status', 'GL Accounting Status']) || pos(3);
    const encodedBy =
      getVal(r, h, ['Encoded By', 'Logged By', 'User']) || pos(4);
    if (!rfpKey && !glStatus) continue;
    out.push({
      rowIndex: r.rowIndex,
      dateChecked,
      rfpKey,
      glDate,
      glStatus,
      encodedBy,
    });
  }
  return out;
}

function parseOnlineBorrowedTable(table: RawSheetTable | undefined): OnlineBorrowedRecord[] {
  if (!table || !Array.isArray(table.rows)) return [];
  const h = makeHeaderIndex(table.headers || []);
  const out: OnlineBorrowedRecord[] = [];
  for (const r of table.rows) {
    const borrowId = getVal(r, h, ['Borrow ID', 'BorrowID', 'ID']);
    const borrower = getVal(r, h, ['Borrower', 'Name', 'Person']);
    const purpose = getVal(r, h, ['Purpose', 'Description', 'Particulars']);
    const amount = getVal(r, h, ['Amount', 'Borrowed Amount']);
    if (!borrowId && !borrower && !purpose && !amount) continue;
    out.push({
      rowIndex: r.rowIndex,
      borrowId: borrowId || `BRW-ROW-${r.rowIndex}`,
      dateBorrowed:
        parseSheetDateToIso(getVal(r, h, ['Date Borrowed', 'Date'])) ||
        getVal(r, h, ['Date Borrowed', 'Date']),
      borrower,
      sourceFund: getVal(r, h, ['Source Fund', 'Fund', 'Account']),
      purpose,
      amount,
      status: getVal(r, h, ['Status']) || 'Borrowed',
      amountReturned: getVal(r, h, ['Amount Returned', 'Returned Amount']),
      dateReturned:
        parseSheetDateToIso(getVal(r, h, ['Date Returned', 'Return Date'])) ||
        getVal(r, h, ['Date Returned', 'Return Date']),
      reference: getVal(r, h, ['Reference / Proof', 'Reference', 'Proof', 'Ref']),
      remarks: getVal(r, h, ['Remarks', 'Notes']),
      createdBy: getVal(r, h, ['Created By', 'Encoded By']),
      updatedAt: getVal(r, h, ['Updated At']),
    });
  }
  return out;
}

function buildOnlineDeskWorkspaceFromTables(params: {
  loadedAt: string;
  pic: { accessId: string; picName: string; roleScope: OnlineDeskRoleScope };
  tables: Record<string, RawSheetTable>;
  glTrackerRows: GlTrackerRecord[];
  borrowedRows?: OnlineBorrowedRecord[];
}): OnlineDeskWorkspaceData {
  const raw = params;

  // 1. Parse SOA lookup map (for scan links & details)
  const soaById: OnlineDeskWorkspaceData['soaById'] = {};
  const soaTable = raw.tables?.SOA;
  if (soaTable && Array.isArray(soaTable.rows)) {
    const h = makeHeaderIndex(soaTable.headers || []);
    for (const r of soaTable.rows) {
      const soaId = getVal(r, h, ['SOA ID', 'Request ID']);
      if (!soaId) continue;
      soaById[soaId.toLowerCase()] = {
        soaId,
        type: getVal(r, h, ['Type', 'Transaction Type']) || 'Bills',
        accountNo: getVal(r, h, ['Account No', 'Account_No', 'AccountNo']),
        payee: getVal(r, h, ['Payee', 'Biller']),
        site: getVal(r, h, ['Site', 'Site Code']),
        developer: getVal(r, h, ['Developer', 'Company']),
        year: getVal(r, h, ['Year']),
        month: getVal(r, h, ['Month']),
        dueDate: parseSheetDateToIso(getVal(r, h, ['Due Date'])) || getVal(r, h, ['Due Date']),
        gracePeriod: parseSheetDateToIso(getVal(r, h, ['Grace Period'])) || getVal(r, h, ['Grace Period']),
        arrear: getVal(r, h, ['Arrear', 'Arrears']),
        currentDue: getVal(r, h, ['Current Due', 'Current Amount']),
        amountBeforeDue: getVal(r, h, ['Amount Before Due']),
        totalDue: getVal(r, h, ['Total Due', 'Total Amount']),
        link: getVal(r, h, ['Link', 'Drive Folder Link'], true),
        consumption: getVal(r, h, ['Consumption']),
        dateFrom: parseSheetDateToIso(getVal(r, h, ['From', 'Date From'])) || getVal(r, h, ['From', 'Date From']),
        dateTo: parseSheetDateToIso(getVal(r, h, ['To', 'Date To'])) || getVal(r, h, ['To', 'Date To']),
        isContested: getVal(r, h, ['Contest Status', 'Contested']).toLowerCase() === 'contested',
        contestReason: getVal(r, h, ['Contest Reason', 'Contest Remarks']),
        ...(() => {
          const deferSt = getVal(r, h, ['Defer Status', 'Hold Status', 'Deferred']);
          const deferUntilRaw = getVal(r, h, ['Defer Until Date', 'Hold Until Date', 'Defer Until']);
          const deferUntil = parseSheetDateToIso(deferUntilRaw) || deferUntilRaw;
          const isDeferred = /^deferred|on\s*hold/i.test(deferSt);
          const nowLocal = new Date();
          const todayIso = `${nowLocal.getFullYear()}-${String(nowLocal.getMonth() + 1).padStart(2, '0')}-${String(nowLocal.getDate()).padStart(2, '0')}`;
          const isDeferredMatured = Boolean(
            isDeferred && /^\d{4}-\d{2}-\d{2}$/.test(deferUntil) && todayIso >= deferUntil
          );
          return {
            isDeferred,
            isDeferredMatured,
            isDeferredActive: Boolean(isDeferred && !isDeferredMatured),
            deferUntilDate: deferUntil,
            deferReason: getVal(r, h, ['Defer Reason', 'Hold Reason']),
            isLoss:
              /^loss|tagged\s*as\s*loss/i.test(getVal(r, h, ['Loss Status', 'Is Loss'])) &&
              (getVal(r, h, ['Type', 'Transaction Type']) || '').toLowerCase() !== 'cancelled',
            lossDate:
              parseSheetDateToIso(getVal(r, h, ['Loss Date'])) || getVal(r, h, ['Loss Date']),
            lossReason: getVal(r, h, ['Loss Reason']),
            lossSourceFund: getVal(r, h, ['Loss Source Fund', 'Source Fund']),
            lossBy: getVal(r, h, ['Loss By']),
            rowIndex: r.rowIndex,
          };
        })(),
      };
    }
  }

  // 2. Parse Online_Payment rows
  const onlinePaymentRows: OnlinePaymentRecord[] = [];
  const opTable = raw.tables?.Online_Payment;
  if (opTable && Array.isArray(opTable.rows)) {
    const h = makeHeaderIndex(opTable.headers || []);
    for (const r of opTable.rows) {
      const soaId = getVal(r, h, ['SOA ID', 'Request ID']);
      const accountNo = getVal(r, h, ['Account No', 'Account_No', 'AccountNo']);
      const totalDue = getVal(r, h, ['Total Due', 'Total Amount', 'Amount']);
      if (!soaId && !accountNo && !totalDue) continue;
      const soaRef = soaId ? soaById[soaId.toLowerCase()] : undefined;
      const dueRaw = getVal(r, h, ['Due Date']);
      const payDateRaw = getVal(r, h, ['Payment Date', 'Paid Date', 'Date Paid']);
      const cells: Record<string, string> = {};
      (opTable.headers || []).forEach((hdr, i) => {
        if (hdr) cells[hdr] = String(r.values[i] ?? '').trim();
      });
      const mergedSourceFund =
        getVal(r, h, ['Source Fund', 'SourceFund']) ||
        getVal(r, h, ['Channel / Source Fund', 'Channel']);
      onlinePaymentRows.push({
        rowIndex: r.rowIndex,
        soaId,
        type: getVal(r, h, ['Type', 'Transaction Type']) || soaRef?.type || 'Bills',
        year: getVal(r, h, ['Year']) || soaRef?.year || '',
        month: getVal(r, h, ['Month']) || soaRef?.month || '',
        accountNo: accountNo || soaRef?.accountNo || '',
        payee: getVal(r, h, ['Payee', 'Biller']) || soaRef?.payee || '',
        developer: getVal(r, h, ['Developer', 'Company']) || soaRef?.developer || '',
        dueDate: parseSheetDateToIso(dueRaw) || dueRaw || soaRef?.dueDate || '',
        amountBeforeDue: getVal(r, h, ['Amount Before Due']),
        totalDue: totalDue || soaRef?.totalDue || '',
        payType: getVal(r, h, ['Pay Type', 'Payment Type']) || 'Online',
        status: getVal(r, h, ['Status', 'Payment Status']),
        link: getVal(r, h, ['Link', 'Drive Folder Link'], true) || soaRef?.link || '',
        dateAdded: getVal(r, h, ['Date Added', 'Added Date']),
        addedBy: getVal(r, h, ['Added By']),
        paymentDate: parseSheetDateToIso(payDateRaw) || payDateRaw,
        actualAmountPaid: getVal(r, h, ['Actual Amount Paid', 'Actual Paid', 'Amount Paid']),
        transactionFee: getVal(r, h, ['Transaction Fee', 'Tx Fee']),
        transferFee: getVal(r, h, ['Transfer Fee', 'Transfer Fees']),
        sourceFund: mergedSourceFund,
        channelSourceFund: getVal(r, h, ['Channel / Source Fund', 'Channel']) || mergedSourceFund,
        paymentRef: getVal(r, h, ['Payment Ref / OR', 'Payment Ref', 'OR No']),
        paidBy: getVal(r, h, ['Paid By']),
        paymentRemarks: getVal(r, h, ['Payment Remarks', 'Remarks']),
        partialPaymentsJson: getVal(r, h, ['Partial Payments JSON', 'PartialPaymentsJSON']),
        cells,
      });
    }
  }

  // 3. Parse Online_Replenishment rows
  const onlineReplenishmentRows: OnlineReplenishmentRecord[] = [];
  const repTable = raw.tables?.Online_Replenishment;
  if (repTable && Array.isArray(repTable.rows)) {
    const h = makeHeaderIndex(repTable.headers || []);
    for (const r of repTable.rows) {
      const rfpKey = getVal(r, h, ['RfpKey', 'RFPHelper', 'RFP Key']);
      if (!rfpKey) continue;
      onlineReplenishmentRows.push({
        rowIndex: r.rowIndex,
        rfpKey,
        developer: getVal(r, h, ['Developer']),
        rfpNo: getVal(r, h, ['RFP No', 'RFP No.']),
        rfpDate: parseSheetDateToIso(getVal(r, h, ['RFP Date'])) || getVal(r, h, ['RFP Date']),
        accountCount: Number(getVal(r, h, ['AccountCount']) || 0),
        coveredLines: getVal(r, h, ['CoveredLines']).split('|').map((s) => s.trim()).filter(Boolean),
        rfpTotalAmount: parseMoneyNumber(getVal(r, h, ['RfpTotalAmount'])) ?? 0,
        onlinePaidPrincipal: parseMoneyNumber(getVal(r, h, ['OnlinePaidPrincipal'])) ?? 0,
        onlinePaidFees: parseMoneyNumber(getVal(r, h, ['OnlinePaidFees'])) ?? 0,
        varianceAmount: parseMoneyNumber(getVal(r, h, ['VarianceAmount'])) ?? 0,
        checkStatus: getVal(r, h, ['CheckStatus']) || 'VERIFIED',
        replenishmentStatus: getVal(r, h, ['ReplenishmentStatus']) || 'For Replenishment',
        dateReplenished: parseSheetDateToIso(getVal(r, h, ['DateReplenished'])) || getVal(r, h, ['DateReplenished']),
        expectedDate: parseSheetDateToIso(getVal(r, h, ['ExpectedDate'])) || getVal(r, h, ['ExpectedDate']),
        syncSource: getVal(r, h, ['SyncSource']),
        remarks: getVal(r, h, ['Remarks']),
        updatedAt: getVal(r, h, ['UpdatedAt']),
        sourceFund: getVal(r, h, ['SourceFund', 'Source Fund']),
      });
    }
  }

  // 4. Parse active RFP_Request rows (for Left-Behind check & Tab 3 Online RFPs)
  const activeRfpSoaIds = new Set<string>();
  const rfpGroupsMap = new Map<string, RfpBatchGroup>();
  const rfpTable = raw.tables?.RFP_Request;
  if (rfpTable && Array.isArray(rfpTable.rows)) {
    const h = makeHeaderIndex(rfpTable.headers || []);
    for (const r of rfpTable.rows) {
      const rfpNo = getVal(r, h, ['RFP No', 'RFP ID']);
      const rfpCancel = getVal(r, h, ['RFP Cancel']);
      const rfpStatus = getVal(r, h, ['RFP Status', 'Status']);
      const isCancelled =
        /cancel|void/i.test(rfpCancel) || /cancel|void/i.test(rfpStatus);
      const requestId = getVal(r, h, ['Request ID', 'SOA ID']);
      if (!isCancelled && requestId && rfpNo) {
        activeRfpSoaIds.add(requestId.toLowerCase());
      }
      if (isCancelled || !rfpNo) continue;

      const payType = getVal(r, h, ['Pay Type', 'Payment Type']);
      const rfpCat = getVal(r, h, ['Type']);
      const isOnline =
        /online|prf|e-?bank|gcash|maya|liquidat/i.test(payType) ||
        /online|liquidat/i.test(rfpCat);
      if (!isOnline) continue;

      const soaRef = requestId ? soaById[requestId.toLowerCase()] : undefined;
      const developer = (
        getVal(r, h, ['Developer', 'Company']) ||
        soaRef?.developer ||
        ''
      ).toUpperCase();
      const rfpDate = parseSheetDateToIso(getVal(r, h, ['RFP Date'])) || getVal(r, h, ['RFP Date']);
      const cvDate = parseSheetDateToIso(getVal(r, h, ['CV Date'])) || getVal(r, h, ['CV Date']);
      const cvNumber = getVal(r, h, ['CV Number', 'CV No']);
      const amtNum = parseMoneyNumber(getVal(r, h, ['RFP Amount', 'Amount'])) ?? 0;

      const rec: RfpRecord = {
        rowIndex: r.rowIndex,
        requestId,
        accountNo: getVal(r, h, ['Account_No', 'Account No', 'AccountNo']) || soaRef?.accountNo || '',
        year: getVal(r, h, ['Year']) || soaRef?.year || '',
        month: getVal(r, h, ['Month']) || soaRef?.month || '',
        transactionType: getVal(r, h, ['Transaction Type']) || soaRef?.type || 'Bills',
        accountStatus: getVal(r, h, ['Account Status']) || 'Active',
        biller: getVal(r, h, ['Biller', 'Payee']) || soaRef?.payee || '',
        site: getVal(r, h, ['Site']) || soaRef?.site || '',
        developer,
        rfpCategory: rfpCat || (isOnline ? 'Online Liquidation' : 'Regular'),
        submitted: getVal(r, h, ['Submitted']),
        link: getVal(r, h, ['Link'], true) || soaRef?.link || '',
        dateFrom:
          parseSheetDateToIso(getVal(r, h, ['Date From'])) ||
          getVal(r, h, ['Date From']) ||
          soaRef?.dateFrom ||
          '',
        dateTo:
          parseSheetDateToIso(getVal(r, h, ['Date To'])) ||
          getVal(r, h, ['Date To']) ||
          soaRef?.dateTo ||
          '',
        dueDate:
          parseSheetDateToIso(getVal(r, h, ['Due Date'])) ||
          getVal(r, h, ['Due Date']) ||
          soaRef?.dueDate ||
          '',
        consumption: getVal(r, h, ['Consumption']) || soaRef?.consumption || '',
        payType,
        rfpNo,
        rfpDate,
        rfpAmount: getVal(r, h, ['RFP Amount', 'Amount']),
        rfpCancel,
        rfpStatus,
        cvNumber,
        cvDate,
        cvReceivedDate: parseSheetDateToIso(getVal(r, h, ['Date Received'])) || '',
        paymentDate: parseSheetDateToIso(getVal(r, h, ['Payment Date'])) || '',
        expectedEbanking: addBusinessDaysIso(rfpDate, 4),
        isCancelled: false,
        isOnlineLiquidation: true,
      };

      const groupKey = `${developer}-${rfpNo}`;
      const existing = rfpGroupsMap.get(groupKey);
      if (!existing) {
        rfpGroupsMap.set(groupKey, {
          groupKey,
          rfpNo,
          rfpDate,
          developer,
          billerSummary: rec.biller || 'Online Bills',
          payType,
          isOnlineLiquidation: true,
          isCancelled: false,
          isMultiAccount: false,
          accountCount: 1,
          totalAmount: amtNum,
          cvNumber,
          cvDate,
          cvReceivedDate: rec.cvReceivedDate,
          paymentDate: rec.paymentDate,
          expectedEbanking: addBusinessDaysIso(rfpDate, 4),
          cancelReason: '',
          stage: cvNumber || cvDate ? 'Paid & Liquidated' : 'Pending CV',
          rows: [rec],
          orReceipts: [],
        });
      } else {
        existing.rows.push(rec);
        existing.accountCount = existing.rows.length;
        existing.isMultiAccount = existing.rows.length > 1;
        existing.totalAmount += amtNum;
        if (!existing.cvNumber && cvNumber) existing.cvNumber = cvNumber;
        if (!existing.cvDate && cvDate) existing.cvDate = cvDate;
        if (existing.cvNumber || existing.cvDate) existing.stage = 'Paid & Liquidated';
      }
    }
  }

  const onlineRfpGroups = Array.from(rfpGroupsMap.values()).sort((a, b) =>
    (b.rfpDate || '').localeCompare(a.rfpDate || '')
  );

  const borrowedRows = Array.isArray(raw.borrowedRows)
    ? raw.borrowedRows.map((b) => ({
        ...b,
        dateBorrowed: parseSheetDateToIso(b.dateBorrowed) || b.dateBorrowed,
        dateReturned: parseSheetDateToIso(b.dateReturned) || b.dateReturned,
      }))
    : parseOnlineBorrowedTable(raw.tables?.Online_Borrowed);

  const accountAltMap: Record<string, string> = {};
  const lutAccntsTable = raw.tables?.LUT_Accnts;
  if (lutAccntsTable && Array.isArray(lutAccntsTable.rows)) {
    const lh = makeHeaderIndex(lutAccntsTable.headers || []);
    const tokenSetsByKey = new Map<string, Set<string>>();
    const rowsByAccntId = new Map<string, string[]>();

    for (const r of lutAccntsTable.rows) {
      const accntId = getVal(r, lh, ['AccntID', 'Account ID', 'AcctID']);
      const acctNo = getVal(r, lh, ['AccountNo', 'Account No', 'Account Number']);
      const acctAlt = getVal(r, lh, ['AccountNoAlt', 'Account No Alt', 'Alt Account No', 'CAN']);
      const vals = [accntId, acctNo, acctAlt].filter(Boolean);
      if (vals.length === 0) continue;

      if (accntId) {
        const idKey = accntId.trim().toLowerCase();
        const prev = rowsByAccntId.get(idKey) || [];
        prev.push(...vals);
        rowsByAccntId.set(idKey, prev);
      } else {
        const groupKey = normalizeAccountKey(acctNo || acctAlt);
        if (groupKey) {
          const prev = rowsByAccntId.get(`__no_id_${groupKey}`) || [];
          prev.push(...vals);
          rowsByAccntId.set(`__no_id_${groupKey}`, prev);
        }
      }
    }

    for (const vals of rowsByAccntId.values()) {
      const groupKeys = new Set<string>();
      const groupTokens = new Set<string>();
      for (const v of vals) {
        const trimmed = v.trim();
        if (!trimmed) continue;
        groupTokens.add(trimmed.toLowerCase());
        const compact = normalizeAccountSearchDigits(trimmed);
        if (compact) {
          groupTokens.add(compact);
          groupKeys.add(compact);
        }
        const norm = normalizeAccountKey(trimmed);
        if (norm) groupKeys.add(norm);
      }
      for (const k of groupKeys) {
        let set = tokenSetsByKey.get(k);
        if (!set) {
          set = new Set<string>();
          tokenSetsByKey.set(k, set);
        }
        for (const t of groupTokens) set.add(t);
      }
    }

    for (const [k, set] of tokenSetsByKey.entries()) {
      accountAltMap[k] = Array.from(set).join(' ');
    }
  }

  return {
    loadedAt: raw.loadedAt,
    pic: raw.pic,
    onlinePaymentRows,
    onlineRfpGroups,
    onlineReplenishmentRows,
    glTrackerRows: raw.glTrackerRows || [],
    borrowedRows,
    soaById,
    activeRfpSoaIds,
    accountAltMap,
  };
}

export async function fetchOnlineDeskWorkspace(
  appsScriptUrl: string,
  token: string
): Promise<OnlineDeskWorkspaceData> {
  const raw = await postBridgeJson<{
    loadedAt: string;
    pic: { accessId: string; picName: string; roleScope: OnlineDeskRoleScope };
    tables: Record<string, RawSheetTable>;
    glTrackerRows: GlTrackerRecord[];
    borrowedRows?: OnlineBorrowedRecord[];
  }>(appsScriptUrl, {
    action: 'deskReadWorkspace',
    token,
  });
  return buildOnlineDeskWorkspaceFromTables(raw);
}

export async function fetchPortalOnlineDeskWorkspace(
  appsScriptUrl: string,
  pic: { accessId: string; picName: string; roleScope: OnlineDeskRoleScope }
): Promise<OnlineDeskWorkspaceData> {
  const tables = await postBridgeJson<Record<string, RawSheetTable>>(appsScriptUrl, {
    action: 'opsReadMultiple',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    sheetNames: [
      'Online_Payment',
      'Online_Replenishment',
      'RFP_Request',
      'SOA',
      'GL_Tracker',
      'Online_Borrowed',
      'LUT_Accnts',
    ],
    linkSheets: ['SOA'],
    bypassCache: true,
  });
  const glTrackerRows = parseGlTrackerTable(tables?.GL_Tracker);
  return buildOnlineDeskWorkspaceFromTables({
    loadedAt: new Date().toISOString(),
    pic,
    tables: tables || {},
    glTrackerRows,
  });
}

export async function fetchOnlineBorrowedRecords(
  appsScriptUrl: string
): Promise<OnlineBorrowedRecord[]> {
  const res = await postBridgeJson<OnlineBorrowedRecord[]>(appsScriptUrl, {
    action: 'opsReadOnlineBorrowed',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  });
  return Array.isArray(res) ? res : [];
}

export async function saveOnlineBorrowedEntry(
  appsScriptUrl: string,
  record: OnlineBorrowedSaveInput,
  options: { token?: string; actorUsername?: string }
): Promise<{ rowIndex: number; borrowId: string; status: string }> {
  const payloadRecord = {
    ...record,
    dateBorrowed: formatIsoToSheetDate(record.dateBorrowed),
    dateReturned: record.dateReturned ? formatIsoToSheetDate(record.dateReturned) : '',
  };
  if (options.token) {
    return postBridgeJson(appsScriptUrl, {
      action: 'deskSaveBorrowed',
      token: options.token,
      record: payloadRecord,
    });
  }
  return postBridgeJson(appsScriptUrl, {
    action: 'opsSaveOnlineBorrowed',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    record: payloadRecord,
    auditMeta: {
      actorUsername: options.actorUsername || 'Portal User',
      moduleSource: 'Online Payment Desk (Borrowed)',
    },
  });
}

export async function deleteOnlineBorrowedEntry(
  appsScriptUrl: string,
  rowIndex: number,
  borrowId: string,
  options: { token?: string; actorUsername?: string }
): Promise<{ deletedRowIndex: number; borrowId: string }> {
  if (options.token) {
    return postBridgeJson(appsScriptUrl, {
      action: 'deskDeleteBorrowed',
      token: options.token,
      rowIndex,
      borrowId,
    });
  }
  return postBridgeJson(appsScriptUrl, {
    action: 'opsDeleteOnlineBorrowed',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    rowIndex,
    borrowId,
    auditMeta: {
      actorUsername: options.actorUsername || 'Portal User',
      moduleSource: 'Online Payment Desk (Borrowed)',
    },
  });
}

export async function submitDeskMarkPaidOnline(
  appsScriptUrl: string,
  token: string,
  items: Array<{
    rowIndex: number;
    soaId: string;
    accountNo: string;
    status?: string;
    paymentDate: string;
    actualAmountPaid: string;
    transactionFee: string;
    transferFee: string;
    sourceFund: string;
    channelSourceFund: string;
    paymentRef: string;
    paymentRemarks?: string;
    coveredPeriods?: string;
    partialPaymentsJson?: string;
    summary?: string;
  }>,
  addOnFees?: Array<{
    type: string;
    amount: number;
    accountNo: string;
    year: string;
    month: string;
    developer: string;
    payee: string;
    dueDate: string;
    link: string;
  }>
): Promise<{ updatedCount: number; createdFeeSoas?: number; picName: string }> {
  return postBridgeJson(appsScriptUrl, {
    action: 'deskMarkPaidOnline',
    token,
    items: items.map((it) => ({
      ...it,
      paymentDate: formatIsoToSheetDate(it.paymentDate),
    })),
    addOnFees: (addOnFees || []).map((f) => ({
      ...f,
      dueDate: formatIsoToSheetDate(f.dueDate),
    })),
  });
}

export async function submitDeskLogGlStatus(
  appsScriptUrl: string,
  token: string,
  params: {
    rfpKey: string;
    dateChecked: string;
    glDate: string;
    glStatus: string;
  }
): Promise<{ appended: number; skippedDuplicates: number }> {
  return postBridgeJson(appsScriptUrl, {
    action: 'deskLogGlStatus',
    token,
    rfpKey: params.rfpKey,
    dateChecked: formatIsoToSheetDate(params.dateChecked),
    glDate: formatIsoToSheetDate(params.glDate),
    glStatus: params.glStatus,
  });
}

export async function submitDeskTagReplenished(
  appsScriptUrl: string,
  token: string,
  params: {
    groups: RfpBatchGroup[];
    dateReplenished: string;
    remarks: string;
    sourceFundByGroupKey?: Record<string, string>;
  }
): Promise<unknown> {
  const { groups, dateReplenished, remarks, sourceFundByGroupKey } = params;
  const records = groups.map((group) => {
    const coveredLines = group.rows
      .map((r) => `${normalizeMonthName(r.month)}_${normalizeYearValue(r.year)}_${r.accountNo}`)
      .join(' | ');
    return {
      rfpKey: group.groupKey,
      developer: group.developer,
      rfpNo: group.rfpNo,
      rfpDate: formatIsoToSheetDate(group.rfpDate),
      accountCount: group.accountCount,
      coveredLines,
      rfpTotalAmount: Number(group.totalAmount.toFixed(2)),
      onlinePaidPrincipal: Number(group.totalAmount.toFixed(2)),
      onlinePaidFees: 0,
      varianceAmount: 0,
      checkStatus: 'VERIFIED',
      dateReplenished: formatIsoToSheetDate(dateReplenished),
      expectedDate: formatIsoToSheetDate(group.expectedEbanking),
      remarks,
      sourceFund: sourceFundByGroupKey?.[group.groupKey.toLowerCase()] || '',
    };
  });
  return postBridgeJson(appsScriptUrl, {
    action: 'deskTagReplenished',
    token,
    records,
  });
}

export async function submitDeskRevertReplenished(
  appsScriptUrl: string,
  token: string,
  params: {
    group: RfpBatchGroup;
    remarks?: string;
    sourceFund?: string;
  }
): Promise<unknown> {
  const { group, remarks = '', sourceFund = '' } = params;
  const coveredLines = group.rows
    .map((r) => `${normalizeMonthName(r.month)}_${normalizeYearValue(r.year)}_${r.accountNo}`)
    .join(' | ');
  return postBridgeJson(appsScriptUrl, {
    action: 'deskTagReplenished',
    token,
    records: [
      {
        rfpKey: group.groupKey,
        developer: group.developer,
        rfpNo: group.rfpNo,
        rfpDate: formatIsoToSheetDate(group.rfpDate),
        accountCount: group.accountCount,
        coveredLines,
        rfpTotalAmount: group.totalAmount,
        onlinePaidPrincipal: group.totalAmount,
        onlinePaidFees: 0,
        varianceAmount: 0,
        checkStatus: 'VERIFIED',
        replenishmentStatus: 'For Replenishment',
        dateReplenished: '',
        expectedDate: formatIsoToSheetDate(group.expectedEbanking),
        remarks: remarks || 'Reverted to For Replenishment',
        sourceFund,
      },
    ],
  });
}

/* ==================== MAIN PORTAL EMBEDDED DESK WRITES (ZERO Code.gs CHANGES) ==================== */

const ONLINE_PAYMENT_NATIVE_EXTRA_HEADERS = [
  'Payment Date',
  'Actual Amount Paid',
  'Transaction Fee',
  'Transfer Fee',
  'Source Fund',
  'Payment Ref / OR',
  'Paid By',
  'Payment Remarks',
  'CoveredPeriods',
];

export async function submitPortalMarkPaidOnline(
  appsScriptUrl: string,
  actor: { picName: string; username: string },
  items: Parameters<typeof submitDeskMarkPaidOnline>[2],
  addOnFees?: Parameters<typeof submitDeskMarkPaidOnline>[3]
): Promise<{ updatedCount: number; createdFeeSoas?: number; picName: string }> {
  const updates = items.map((it) => {
    const unifiedSourceFund = (it.sourceFund || it.channelSourceFund || '').trim();
    const record: Record<string, string> = {
      Status: (it.status || 'Paid Online').trim() || 'Paid Online',
      'Payment Date': formatIsoToSheetDate(it.paymentDate),
      'Actual Amount Paid': it.actualAmountPaid || '',
      'Transaction Fee': it.transactionFee || '',
      'Transfer Fee': it.transferFee || '',
      'Source Fund': unifiedSourceFund,
      'Payment Ref / OR': it.paymentRef || '',
      'Paid By': actor.picName,
      'Payment Remarks': it.paymentRemarks || '',
    };
    if (it.coveredPeriods) {
      record.CoveredPeriods = it.coveredPeriods;
    }
    if (it.partialPaymentsJson !== undefined) {
      record['Partial Payments JSON'] = it.partialPaymentsJson;
    }
    return {
      rowIndex: it.rowIndex,
      expectedKeyColumn: it.soaId ? 'SOA ID' : '',
      expectedKeyValue: it.soaId || '',
      recordKey: it.soaId || it.accountNo || `Row #${it.rowIndex}`,
      summary: it.summary || `Marked Paid Online via Main Portal Desk (${actor.picName})`,
      record,
    };
  });

  const paidAuditMeta = {
    actorUsername: actor.username,
    moduleSource: 'Online Payment Desk (Main Portal)',
    actionType: 'UPDATE',
    summary: `Marked ${updates.length} bill(s) Paid Online by ${actor.picName}`,
  };

  let createdFeeSoas = 0;
  const validFees = (addOnFees || []).filter((f) => f.type && f.accountNo && f.amount > 0);
  if (validFees.length > 0) {
    const tsTag = new Date()
      .toISOString()
      .replace(/[-:TZ.]/g, '')
      .slice(0, 14);
    const feeRecords = validFees.map((fee, idx) => ({
      'SOA ID': `SOA-FEE-${tsTag}-${idx + 1}`,
      Type: fee.type,
      Year: fee.year || '',
      Month: fee.month || '',
      'Account No': fee.accountNo,
      Payee: fee.payee || '',
      Developer: fee.developer || '',
      Link: fee.link || '',
      'Due Date': formatIsoToSheetDate(fee.dueDate),
      'Current Due': fee.amount,
      'Total Due': fee.amount,
    }));
    await postBridgeJson(appsScriptUrl, {
      action: 'opsMultiWrite',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      auditMeta: paidAuditMeta,
      operations: [
        {
          op: 'batchUpdate',
          sheetName: 'Online_Payment',
          headerRowIndex: 1,
          headers: ONLINE_PAYMENT_NATIVE_EXTRA_HEADERS,
          updates,
          auditMeta: paidAuditMeta,
        },
        {
          op: 'batchAppend',
          sheetName: 'SOA',
          headerRowIndex: 1,
          records: feeRecords,
          auditMeta: {
            actorUsername: actor.username,
            moduleSource: 'Online Payment Desk (Main Portal)',
            actionType: 'CREATE',
            summary: `Auto-created ${feeRecords.length} add-on fee SOA row(s) via Main Portal Desk (${actor.picName})`,
          },
        },
      ],
    });
    createdFeeSoas = feeRecords.length;
  } else {
    await postBridgeJson(appsScriptUrl, {
      action: 'opsBatchUpdateRows',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: 'Online_Payment',
      headerRowIndex: 1,
      headers: ONLINE_PAYMENT_NATIVE_EXTRA_HEADERS,
      updates,
      auditMeta: paidAuditMeta,
    });
  }

  return {
    updatedCount: updates.length,
    createdFeeSoas,
    picName: actor.picName,
  };
}

export async function submitPortalLogGlStatus(
  appsScriptUrl: string,
  actor: { picName: string; username: string },
  params: {
    rfpKey: string;
    dateChecked: string;
    glDate: string;
    glStatus: string;
  }
): Promise<{ appended: number; skippedDuplicates: number }> {
  return postBridgeJson(appsScriptUrl, {
    action: 'opsAppendGlTrackerRows',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    rows: [
      {
        dateChecked: formatIsoToSheetDate(params.dateChecked),
        rfpKey: params.rfpKey,
        glDate: formatIsoToSheetDate(params.glDate),
        glStatus: params.glStatus,
        encodedBy: actor.picName,
      },
    ],
    auditMeta: {
      actorUsername: actor.username,
      moduleSource: 'Online Payment Desk (GL Tracker)',
      actionType: 'CREATE',
      summary: `Logged GL Status "${params.glStatus}" for ${params.rfpKey} (GL Date: ${formatIsoToSheetDate(params.glDate)})`,
    },
  });
}

export async function submitPortalTagReplenished(
  appsScriptUrl: string,
  actor: { picName: string; username: string },
  params: {
    groups: RfpBatchGroup[];
    dateReplenished: string;
    remarks: string;
    sourceFundByGroupKey?: Record<string, string>;
  }
): Promise<unknown> {
  const { groups, dateReplenished, remarks, sourceFundByGroupKey } = params;
  const items = groups.map((group) => {
    const coveredLines = group.rows
      .map((r) => `${normalizeMonthName(r.month)}_${normalizeYearValue(r.year)}_${r.accountNo}`)
      .join(' | ');
    return {
      RfpKey: group.groupKey,
      Developer: group.developer,
      'RFP No': group.rfpNo,
      'RFP Date': formatIsoToSheetDate(group.rfpDate),
      AccountCount: group.accountCount,
      CoveredLines: coveredLines,
      RfpTotalAmount: Number(group.totalAmount.toFixed(2)),
      OnlinePaidPrincipal: Number(group.totalAmount.toFixed(2)),
      OnlinePaidFees: 0,
      VarianceAmount: 0,
      CheckStatus: 'VERIFIED',
      ReplenishmentStatus: 'Replenished',
      DateReplenished: formatIsoToSheetDate(dateReplenished),
      ExpectedDate: formatIsoToSheetDate(group.expectedEbanking),
      SyncSource: `Main Portal Desk (${actor.picName})`,
      Remarks: remarks,
      SourceFund: sourceFundByGroupKey?.[group.groupKey.toLowerCase()] || '',
    };
  });
  return postBridgeJson(appsScriptUrl, {
    action: 'opsUpsertOnlineReplenishment',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    items,
    auditMeta: {
      actorUsername: actor.username,
      moduleSource: 'Online Payment Desk (Liquidation)',
      actionType: 'UPDATE',
      recordKey: items.length === 1 ? items[0].RfpKey : `BATCH_REPL_${items.length}`,
      summary: `Tagged ${items.length} RFP(s) Replenished by ${actor.picName}`,
    },
  });
}

export async function submitPortalRevertReplenished(
  appsScriptUrl: string,
  actor: { picName: string; username: string },
  params: {
    group: RfpBatchGroup;
    remarks?: string;
    sourceFund?: string;
  }
): Promise<unknown> {
  const { group, remarks = '', sourceFund = '' } = params;
  const coveredLines = group.rows
    .map((r) => `${normalizeMonthName(r.month)}_${normalizeYearValue(r.year)}_${r.accountNo}`)
    .join(' | ');
  const item = {
    RfpKey: group.groupKey,
    Developer: group.developer,
    'RFP No': group.rfpNo,
    'RFP Date': formatIsoToSheetDate(group.rfpDate),
    AccountCount: group.accountCount,
    CoveredLines: coveredLines,
    RfpTotalAmount: group.totalAmount,
    OnlinePaidPrincipal: group.totalAmount,
    OnlinePaidFees: 0,
    VarianceAmount: 0,
    CheckStatus: 'VERIFIED',
    ReplenishmentStatus: 'For Replenishment',
    DateReplenished: '',
    ExpectedDate: formatIsoToSheetDate(group.expectedEbanking),
    SyncSource: `Portal (${actor.picName})`,
    Remarks: remarks || 'Reverted to For Replenishment',
    SourceFund: sourceFund,
  };
  return postBridgeJson(appsScriptUrl, {
    action: 'opsUpsertOnlineReplenishment',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    items: [item],
    auditMeta: {
      actorUsername: actor.username,
      moduleSource: 'Online Payment Desk (Liquidation)',
      actionType: 'UPDATE',
      recordKey: group.groupKey,
      summary: `Reverted ${group.groupKey} to For Replenishment by ${actor.picName}`,
    },
  });
}

/* ==================== NON-DESTRUCTIVE ONE-TIME IMPORT FROM PRF SCHEDULE ==================== */

export interface PrfScheduleImportPreview {
  sourceTitle: string;
  loadedAt: string;
  onlinePaymentMatches: Array<{
    rowIndex: number;
    soaId: string;
    accountNo: string;
    period: string;
    existingStatus: string;
    preserveStatus: boolean;
    paymentDate: string;
    actualAmountPaid: string;
    transactionFee: string;
    transferFee: string;
    sourceFund: string;
    channelSourceFund: string;
    paidBy: string;
    paymentRemarks: string;
  }>;
  skippedAlreadyNativePaid: number;
  replenishmentMatches: Array<{
    rfpKey: string;
    rfpNo: string;
    rfpDate: string;
    amount: number;
    expectedDate: string;
    dateReceived: string;
    remarks: string;
  }>;
  skippedAlreadyReplenished: number;
  glTrackerRowsToImport: GlTrackerRecord[];
  inboundSnapshot: PrfInboundBridgeSnapshot;
}

export async function previewPrfScheduleImport(
  dbConfig: DatabaseConfig,
  snapshot: BillingWorkspaceSnapshot
): Promise<PrfScheduleImportPreview> {
  const inbound = await fetchPrfInboundBridge(dbConfig);

  // Index PRF paid rows by canonical Month_Year_AccountNo (plus raw Helper fallback)
  const paidByHelper = new Map<string, (typeof inbound.paidRows)[number]>();
  for (const pr of inbound.paidRows || []) {
    if (!pr.paymentDate || !pr.paymentDate.trim()) continue;
    const key = `${normalizeMonthName(pr.month).toLowerCase()}_${normalizeYearValue(pr.year)}_${normalizeAccountKey(pr.accountNo)}`;
    if (!paidByHelper.has(key)) paidByHelper.set(key, pr);
    const rawHelper = String(pr.helper || '').trim().toLowerCase().replace(/\s+/g, '');
    if (rawHelper && !paidByHelper.has(rawHelper)) paidByHelper.set(rawHelper, pr);
  }

  const activeRfpSoaIds = new Set<string>();
  for (const r of snapshot.rfpAll || []) {
    if (!r.isCancelled && r.requestId) {
      activeRfpSoaIds.add(r.requestId.trim().toLowerCase());
    }
  }

  const onlinePaymentMatches: PrfScheduleImportPreview['onlinePaymentMatches'] = [];
  let skippedAlreadyNativePaid = 0;

  for (const op of snapshot.onlinePaymentRows || []) {
    const stLow = (op.status || '').trim().toLowerCase();
    if (stLow.includes('moved to cheque') || stLow.includes('consolidated into')) continue;
    const key = `${normalizeMonthName(op.month).toLowerCase()}_${normalizeYearValue(op.year)}_${normalizeAccountKey(op.accountNo)}`;
    const rawFallbackKey = `${String(op.month || '').trim().toLowerCase()}_${String(op.year || '').trim()}_${String(op.accountNo || '').trim().toLowerCase()}`.replace(/\s+/g, '');
    const matched = paidByHelper.get(key) || paidByHelper.get(rawFallbackKey);
    if (!matched) continue;
    if (op.paymentDate && op.paymentDate.trim() !== '') {
      skippedAlreadyNativePaid += 1;
      continue;
    }
    const alreadyHasRfp =
      stLow.includes('rfp created') ||
      stLow.includes('liquidat') ||
      (op.soaId ? activeRfpSoaIds.has(op.soaId.trim().toLowerCase()) : false);
    const channelSource = [matched.channel, matched.sourceFund].filter(Boolean).join(' · ');
    onlinePaymentMatches.push({
      rowIndex: op.rowIndex,
      soaId: op.soaId,
      accountNo: op.accountNo,
      period: `${op.month} ${op.year}`.trim(),
      existingStatus: op.status || '',
      preserveStatus: alreadyHasRfp,
      paymentDate: matched.paymentDate,
      actualAmountPaid: matched.amount || '',
      transactionFee: matched.transactionFee,
      transferFee: matched.transferFees,
      sourceFund: matched.sourceFund || '',
      channelSourceFund: channelSource,
      paidBy: matched.userEmail || 'PRF Schedule Import',
      paymentRemarks: matched.remarks || '',
    });
  }

  // Index existing Online_Replenishment by normalized rfpKey (deduping inbound repeats too)
  const existingRepByKey = new Map<string, OnlineReplenishmentRecord>();
  for (const rep of snapshot.onlineReplenishmentRows || []) {
    existingRepByKey.set(normalizeGlRfpKey(rep.rfpKey), rep);
  }

  const replenishmentMatches: PrfScheduleImportPreview['replenishmentMatches'] = [];
  const seenInboundRepKeys = new Set<string>();
  let skippedAlreadyReplenished = 0;
  for (const liq of inbound.liquidationRows || []) {
    if (!liq.dateReceived) continue;
    const normKey = normalizeGlRfpKey(liq.rfpKey);
    if (!normKey || seenInboundRepKeys.has(normKey)) continue;
    seenInboundRepKeys.add(normKey);
    const existing = existingRepByKey.get(normKey);
    if (existing && existing.dateReplenished) {
      skippedAlreadyReplenished += 1;
      continue;
    }
    replenishmentMatches.push({
      rfpKey: liq.rfpKey,
      rfpNo: liq.rfpNo,
      rfpDate: liq.rfpDate,
      amount: parseMoneyNumber(liq.amount) ?? 0,
      expectedDate: liq.expectedDate,
      dateReceived: liq.dateReceived,
      remarks: liq.remarks || 'Imported from PRF Schedule Liquidation V2',
    });
  }

  const glTrackerRowsToImport: GlTrackerRecord[] = (inbound.glTrackerRows || []).map((g) => ({
    dateChecked: g.dateChecked,
    rfpKey: g.rfpKey,
    glDate: g.glDate,
    glStatus: g.glStatus,
    encodedBy: g.encodedBy || 'PRF Schedule Import',
  }));

  return {
    sourceTitle: inbound.sourceTitle,
    loadedAt: inbound.loadedAt,
    onlinePaymentMatches,
    skippedAlreadyNativePaid,
    replenishmentMatches,
    skippedAlreadyReplenished,
    glTrackerRowsToImport,
    inboundSnapshot: inbound,
  };
}

export async function commitPrfScheduleImport(
  dbConfig: DatabaseConfig,
  preview: PrfScheduleImportPreview,
  actorUsername: string
): Promise<{
  onlinePaymentsUpdated: number;
  replenishmentsUpdated: number;
  glRowsAppended: number;
  glRowsSkipped: number;
}> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Apps Script bridge URL is required.');
  }

  let onlinePaymentsUpdated = 0;
  let replenishmentsUpdated = 0;
  let glRowsAppended = 0;
  let glRowsSkipped = 0;

  // 1. Backfill Online_Payment native payment columns (only rows without native Payment Date)
  if (preview.onlinePaymentMatches.length > 0) {
    await postBridgeJson(dbConfig.appsScriptUrl, {
      action: 'opsSyncHeaders',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: 'Online_Payment',
      headers: ONLINE_PAYMENT_NATIVE_EXTRA_HEADERS,
    });
    const updates = preview.onlinePaymentMatches.map((m) => ({
      rowIndex: m.rowIndex,
      expectedKeyColumn: m.soaId ? 'SOA ID' : '',
      expectedKeyValue: m.soaId,
      recordKey: m.soaId || m.accountNo,
      summary: `Imported payment date & fees from PRF Schedule (${m.accountNo})`,
      record: {
        ...(m.preserveStatus ? {} : { Status: 'Paid Online' }),
        'Payment Date': formatIsoToSheetDate(m.paymentDate),
        ...(m.actualAmountPaid ? { 'Actual Amount Paid': m.actualAmountPaid } : {}),
        'Transaction Fee': m.transactionFee,
        'Transfer Fee': m.transferFee,
        ...(m.sourceFund ? { 'Source Fund': m.sourceFund } : {}),
        'Channel / Source Fund': m.channelSourceFund,
        'Paid By': m.paidBy,
        ...(m.paymentRemarks ? { 'Payment Remarks': m.paymentRemarks } : {}),
      },
    }));
    await postBridgeJson(dbConfig.appsScriptUrl, {
      action: 'opsBatchUpdateRows',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      sheetName: 'Online_Payment',
      headers: ONLINE_PAYMENT_NATIVE_EXTRA_HEADERS,
      updates,
      auditMeta: {
        actorUsername,
        moduleSource: 'PRF Schedule One-Time Import',
        actionType: 'UPDATE',
        summary: `Imported ${updates.length} online payment fee/date row(s) from PRF Schedule`,
      },
    });
    onlinePaymentsUpdated = updates.length;
  }

  // 2. Backfill Online_Replenishment dates in one batched upsert (exact PascalCase header keys)
  if (preview.replenishmentMatches.length > 0) {
    const repItems = preview.replenishmentMatches.map((rep) => {
      const dashIdx = rep.rfpKey.indexOf('-');
      const dev = dashIdx > 0 ? rep.rfpKey.slice(0, dashIdx) : '';
      return {
        RfpKey: rep.rfpKey,
        Developer: dev,
        'RFP No': rep.rfpNo,
        'RFP Date': rep.rfpDate,
        RfpTotalAmount: rep.amount,
        ReplenishmentStatus: 'Replenished',
        DateReplenished: rep.dateReceived,
        ExpectedDate: rep.expectedDate,
        SyncSource: 'PRF Schedule Import',
        Remarks: rep.remarks,
      };
    });
    await postBridgeJson(dbConfig.appsScriptUrl, {
      action: 'opsUpsertOnlineReplenishment',
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      items: repItems,
      auditMeta: {
        actorUsername,
        moduleSource: 'PRF Schedule One-Time Import',
        actionType: 'UPDATE',
        summary: `Imported ${repItems.length} replenishment date(s) from PRF Schedule`,
      },
    });
    replenishmentsUpdated = repItems.length;
  }

  // 3. Import GL_Tracker milestone rows (deduplicated server-side)
  if (preview.glTrackerRowsToImport.length > 0) {
    const glRes = await postBridgeJson<{ appended: number; skippedDuplicates: number }>(
      dbConfig.appsScriptUrl,
      {
        action: 'opsAppendGlTrackerRows',
        spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        rows: preview.glTrackerRowsToImport,
        auditMeta: {
          actorUsername,
          moduleSource: 'PRF Schedule One-Time Import',
          actionType: 'CREATE',
          summary: `Imported GL_Tracker rows from PRF Schedule`,
        },
      }
    );
    glRowsAppended = glRes.appended || 0;
    glRowsSkipped = glRes.skippedDuplicates || 0;
  }

  return {
    onlinePaymentsUpdated,
    replenishmentsUpdated,
    glRowsAppended,
    glRowsSkipped,
  };
}

export async function submitDeskTagSoaLoss(
  appsScriptUrl: string,
  token: string,
  payload: {
    soaRowIndex?: number;
    soaId: string;
    isLoss: boolean;
    lossDate?: string;
    lossReason?: string;
    lossSourceFund?: string;
    onlinePaymentRowIndex?: number;
    restoreOnlineStatus?: string;
  }
): Promise<{ soaRowIndex: number; isLoss: boolean }> {
  return postBridgeJson(appsScriptUrl, {
    action: 'deskTagSoaLoss',
    token,
    ...payload,
  });
}

export async function submitDeskAddManualLoss(
  appsScriptUrl: string,
  token: string,
  payload: {
    type: string;
    lossDate: string;
    amount: number;
    developer?: string;
    payee?: string;
    accountNo?: string;
    lossSourceFund?: string;
    lossReason?: string;
  }
): Promise<{ soaId: string; rowIndex: number }> {
  return postBridgeJson(appsScriptUrl, {
    action: 'deskAddManualLoss',
    token,
    ...payload,
  });
}
