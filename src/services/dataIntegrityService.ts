import {
  BillingWorkspaceSnapshot,
  DEFAULT_ONLINE_PAYMENT_HEADERS,
  DEFAULT_RFP_HEADERS,
  OPERATIONAL_BILLING_TABS,
  OnlinePaymentRecord,
  RfpRecord,
  SoaRecord,
} from '../types/billing';
import {
  isMovedToChequeStatus,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseSheetDateToIso,
} from './billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from './sheetsDatabase';

export type IntegrityCategory =
  | 'rfp_batch_disparity'
  | 'soa_online_mismatch'
  | 'soa_rfp_mismatch'
  | 'orphaned_record'
  | 'duplicate_active'
  | 'unregistered_oneoff';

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

  const totalActionableIssues =
    rfpBatchDisparities.length +
    soaOnlineMismatches.length +
    soaRfpMismatches.length +
    orphanedRecords.length +
    duplicateActiveRecords.length;

  return {
    scannedAt: new Date().toISOString(),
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
