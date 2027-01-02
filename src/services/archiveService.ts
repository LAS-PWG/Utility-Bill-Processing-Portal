import {
  ArchiveApplyDeltaResult,
  ArchiveChangeCheckResult,
  ArchiveCloseoutAuditResult,
  ArchiveCloseoutExecuteResult,
  ArchiveManifestEntry,
  ArchiveManifestResponse,
  ArchiveSourceInspection,
  ArchiveYearCommitResult,
  ArchiveYearPreview,
  ArchivedBillRecord,
  HISTORICAL_ARCHIVE_SPREADSHEET_ID,
} from '../types/archive';
import { MigratedBillRecord } from '../types/billing';
import { DatabaseConfig } from './sheetsDatabase';
import {
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseSheetDateToIso,
} from './billingService';

export interface ArchiveAuditMeta {
  actorUsername: string;
  actorName?: string;
  actorRole?: string;
  sourceModule?: string;
  reason?: string;
}

const ARCHIVE_REQUEST_TIMEOUT_MS = 90_000;

interface AppsScriptArchiveResponse<T> {
  ok: boolean;
  data?: T;
  error?: string;
}

// Lightweight in-memory session cache (never fetched on daily operational screens)
let cachedManifest: ArchiveManifestResponse | null = null;
const cachedYearRows = new Map<string, ArchivedBillRecord[]>();

export function invalidateHistoricalArchiveCache(year?: string): void {
  cachedManifest = null;
  if (year) {
    cachedYearRows.delete(String(year).trim());
  } else {
    cachedYearRows.clear();
  }
}

export function getCachedArchiveManifest(): ArchiveManifestResponse | null {
  return cachedManifest;
}

export function getCachedArchiveYearRows(year: string): ArchivedBillRecord[] | undefined {
  return cachedYearRows.get(String(year).trim());
}

async function callArchiveAppsScript<T>(
  config: DatabaseConfig,
  payload: Record<string, unknown>
): Promise<T> {
  const url = config.appsScriptUrl?.trim();
  if (!url) {
    throw new Error(
      'Apps Script Bridge URL is not configured. Connect via the Apps Script bridge to access the Historical Archive.'
    );
  }
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), ARCHIVE_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        archiveSpreadsheetId: HISTORICAL_ARCHIVE_SPREADSHEET_ID,
        ...payload,
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: AppsScriptArchiveResponse<T>;
    try {
      parsed = JSON.parse(text) as AppsScriptArchiveResponse<T>;
    } catch {
      throw new Error(
        `Unexpected response from Apps Script bridge (HTTP ${res.status}). Ensure Code.gs v2.11.0 is deployed.`
      );
    }
    if (!parsed.ok) {
      throw new Error(parsed.error || 'Historical Archive request failed.');
    }
    return parsed.data as T;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(
        'Historical Archive request timed out (90s). Retry or extract one year at a time.'
      );
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
  }
}

function buildHeaderLookup(headers: string[]): Record<string, number> {
  const map: Record<string, number> = {};
  headers.forEach((h, idx) => {
    const norm = String(h || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (norm && map[norm] === undefined) {
      map[norm] = idx;
    }
  });
  return map;
}

function cellByAliases(
  values: string[],
  hMap: Record<string, number>,
  aliases: string[],
  fallbackIdx?: number
): string {
  for (const a of aliases) {
    const norm = a.toLowerCase().replace(/[^a-z0-9]/g, '');
    const idx = hMap[norm];
    if (idx !== undefined && idx < values.length) {
      const v = String(values[idx] || '').trim();
      if (v !== '') return v;
    }
  }
  if (fallbackIdx !== undefined && fallbackIdx >= 0 && fallbackIdx < values.length) {
    return String(values[fallbackIdx] || '').trim();
  }
  return '';
}

function parseRawArchiveRow(
  rowIndex: number,
  values: string[],
  hMap: Record<string, number>,
  tabName: string,
  fallbackYear: string
): ArchivedBillRecord {
  const legacyRow = cellByAliases(values, hMap, ['Legacy Row'], 0);
  const migrationStatus = cellByAliases(values, hMap, ['Migration Status'], 1);
  const feeAllocationMode = cellByAliases(values, hMap, ['Fee Allocation Mode'], 2);
  const cvMatchQuality = cellByAliases(values, hMap, ['CV Match Quality'], 3);
  const migrationNotes = cellByAliases(values, hMap, ['Migration Notes'], 4);
  const referenceId = cellByAliases(values, hMap, ['Reference ID'], 5);
  const accountNo = cellByAliases(values, hMap, ['Account No', 'Account_No', 'Account Number'], 6);
  const year = normalizeYearValue(cellByAliases(values, hMap, ['Year'], 7)) || fallbackYear;
  const month = normalizeMonthName(cellByAliases(values, hMap, ['Month'], 8));
  const type = cellByAliases(values, hMap, ['Transaction Type', 'Type'], 9) || 'Bills';
  const biller = cellByAliases(values, hMap, ['Biller', 'Payee'], 10);
  const site = cellByAliases(values, hMap, ['Site'], 11);
  const developer = cellByAliases(values, hMap, ['Developer'], 12);
  const dateSubmitted = parseSheetDateToIso(cellByAliases(values, hMap, ['Date Submitted'], 13));
  const dateFrom = parseSheetDateToIso(cellByAliases(values, hMap, ['Date From'], 14));
  const dateTo = parseSheetDateToIso(cellByAliases(values, hMap, ['Date To'], 15));
  const dueDate = parseSheetDateToIso(cellByAliases(values, hMap, ['Due Date'], 16));
  const consumption = cellByAliases(values, hMap, ['Consumption'], 17);
  const amount = cellByAliases(values, hMap, ['Amount'], 18);
  const link = cellByAliases(values, hMap, ['Link'], 19);
  const payType = cellByAliases(values, hMap, ['Pay Type'], 20);
  const rfpNo = cellByAliases(values, hMap, ['RFP No'], 21);
  const rfpDate = parseSheetDateToIso(cellByAliases(values, hMap, ['RFP Date'], 22));
  const rfpAmount = cellByAliases(values, hMap, ['RFP Amount'], 23);
  const rfpStatus = cellByAliases(values, hMap, ['RFP Status'], 24);
  const rfpCancel = cellByAliases(values, hMap, ['RFP Cancel'], 25);
  const expectedEbanking = cellByAliases(values, hMap, ['Expected Ebanking'], 26);
  const cvNo = cellByAliases(values, hMap, ['CV Number', 'CV No'], 27);
  const cvDate = parseSheetDateToIso(cellByAliases(values, hMap, ['CV Date'], 28));
  const cvReceivedDate = parseSheetDateToIso(cellByAliases(values, hMap, ['Date Received'], 29));
  const paymentDate = parseSheetDateToIso(cellByAliases(values, hMap, ['Payment Date'], 30));
  const orSummary = cellByAliases(values, hMap, ['OR Summary'], 31);
  const orCountRaw = cellByAliases(values, hMap, ['OR Count'], 32);
  const receiptTypes = cellByAliases(values, hMap, ['Receipt Types'], 33);

  const accntId = cellByAliases(values, hMap, ['AccntID', 'Account ID'], 34);
  const sourceOrigin = cellByAliases(values, hMap, ['Source Origin'], 35) || 'LEGACY_DATABASE';
  const recordKey =
    cellByAliases(values, hMap, ['Record Key'], 36) ||
    `${tabName}|${normalizeAccountKey(accountNo)}|${year}|${month}|R${rowIndex}`;
  const contentHash = cellByAliases(values, hMap, ['Content Hash'], 37);
  const lastSyncedAt = cellByAliases(values, hMap, ['Last Synced At'], 38);

  const lowMig = migrationStatus.toLowerCase();
  const isCancelled =
    Boolean(rfpCancel) ||
    lowMig.includes('cancel') ||
    rfpStatus.toLowerCase().includes('cancel');
  const isDuplicateSuperseded = lowMig.includes('superseded');
  const isPromotedToLive =
    lowMig === 'migrated_to_live' || lowMig === 'closed_in_old_db';

  return {
    rowIndex,
    referenceId,
    accountNo,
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
    status: rfpStatus || migrationStatus || 'Archived',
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
    orCount: Number(orCountRaw) || (orSummary ? orSummary.split(';').filter(Boolean).length : 0),
    receiptTypes,
    isCancelled,
    isDuplicateSuperseded,
    isPromotedToLive,
    accntId,
    sourceOrigin,
    recordKey,
    contentHash,
    lastSyncedAt,
    archiveTabName: tabName,
  };
}

export async function fetchArchiveManifest(
  config: DatabaseConfig,
  options?: { bypassCache?: boolean }
): Promise<ArchiveManifestResponse> {
  if (!options?.bypassCache && cachedManifest) {
    return cachedManifest;
  }
  const data = await callArchiveAppsScript<ArchiveManifestResponse>(config, {
    action: 'archiveReadManifest',
  });
  cachedManifest = data;
  return data;
}

export async function fetchArchiveYearsOnDemand(
  config: DatabaseConfig,
  years: string[],
  options?: { bypassCache?: boolean }
): Promise<{
  manifest: ArchiveManifestResponse | null;
  byYear: Record<string, ArchivedBillRecord[]>;
  allRecords: ArchivedBillRecord[];
}> {
  const cleanYears = Array.from(
    new Set(years.map((y) => String(y || '').trim()).filter((y) => /^\d{4}$/.test(y)))
  ).sort();

  const missingYears = options?.bypassCache
    ? cleanYears
    : cleanYears.filter((y) => !cachedYearRows.has(y));

  if (missingYears.length > 0) {
    interface RawYearPayload {
      spreadsheetId: string;
      manifest: ArchiveManifestResponse;
      years: Record<
        string,
        {
          year: string;
          tabName: string;
          missing: boolean;
          headers: string[];
          rows: Array<{ rowIndex: number; values: string[] }>;
        }
      >;
    }
    const resp = await callArchiveAppsScript<RawYearPayload>(config, {
      action: 'archiveReadYear',
      years: missingYears,
      bypassCache: Boolean(options?.bypassCache),
    });
    if (resp.manifest) {
      cachedManifest = resp.manifest;
    }
    for (const yr of missingYears) {
      const tabPayload = resp.years?.[yr];
      if (!tabPayload || !tabPayload.rows) {
        cachedYearRows.set(yr, []);
        continue;
      }
      const hMap = buildHeaderLookup(tabPayload.headers || []);
      const parsed = tabPayload.rows.map((r) =>
        parseRawArchiveRow(r.rowIndex, r.values || [], hMap, tabPayload.tabName, yr)
      );
      cachedYearRows.set(yr, parsed);
    }
  }

  const byYear: Record<string, ArchivedBillRecord[]> = {};
  const allRecords: ArchivedBillRecord[] = [];
  for (const yr of cleanYears) {
    const list = cachedYearRows.get(yr) || [];
    byYear[yr] = list;
    allRecords.push(...list);
  }
  return {
    manifest: cachedManifest,
    byYear,
    allRecords,
  };
}

/**
 * Merges live `Migrated_Bills_2026` with on-demand `Archive_YYYY` rows with ZERO double-counting.
 * Rules:
 * - Any Archive_2026 row tagged `Migrated_To_Live` or `Closed_In_Old_DB` is excluded (already in live 2027).
 * - If a 2026 record already exists in `Migrated_Bills_2026` (matched by Legacy Row or Account+Period+RFP),
 *   keep the authoritative `Migrated_Bills_2026` copy so totals are never doubled.
 * - Pre-2026 archive rows and non-overlapping 2026 archive rows are included seamlessly.
 */
export function mergeMigratedWithArchiveRecords(
  migrated2026: MigratedBillRecord[],
  archiveRecords: ArchivedBillRecord[],
  accountEquivalenceMap?: Map<string, Set<string>> | Record<string, string>
): MigratedBillRecord[] {
  if (!archiveRecords.length) return migrated2026;
  const canonical = (acc: string) => {
    const n = normalizeAccountKey(acc);
    if (!n || !accountEquivalenceMap) return n;
    if (accountEquivalenceMap instanceof Map) {
      const group = accountEquivalenceMap.get(n);
      if (group && group.size > 0) {
        return Array.from(group).sort()[0] || n;
      }
      return n;
    }
    return accountEquivalenceMap[n] || n;
  };

  const existing2026LegacyRows = new Set<string>();
  const existing2026Composite = new Set<string>();
  for (const m of migrated2026) {
    if (m.year === '2026') {
      if (m.legacyRow) existing2026LegacyRows.add(m.legacyRow.trim());
      const ck = `${canonical(m.accountNo)}|${m.year}|${normalizeMonthName(m.month).toLowerCase()}|${(m.rfpNo || '').trim().toLowerCase()}`;
      existing2026Composite.add(ck);
    }
  }

  const merged: MigratedBillRecord[] = [...migrated2026];
  for (const arc of archiveRecords) {
    if (arc.isPromotedToLive) continue;
    if (arc.year === '2026') {
      if (arc.legacyRow && existing2026LegacyRows.has(arc.legacyRow.trim())) continue;
      const ck = `${canonical(arc.accountNo)}|${arc.year}|${normalizeMonthName(arc.month).toLowerCase()}|${(arc.rfpNo || '').trim().toLowerCase()}`;
      if (existing2026Composite.has(ck)) continue;
    }
    merged.push(arc);
  }
  return merged;
}

export async function inspectHistoricalArchiveSources(
  config: DatabaseConfig
): Promise<ArchiveSourceInspection> {
  return callArchiveAppsScript<ArchiveSourceInspection>(config, {
    action: 'archiveInspectSources',
  });
}

export async function previewHistoricalArchiveYear(
  config: DatabaseConfig,
  year: string,
  feeAllocationMode: 'EQUAL_SPLIT' | 'PRIMARY_ACCOUNT' = 'EQUAL_SPLIT'
): Promise<ArchiveYearPreview> {
  return callArchiveAppsScript<ArchiveYearPreview>(config, {
    action: 'archivePreviewYear',
    year,
    feeAllocationMode,
  });
}

export async function commitHistoricalArchiveYear(
  config: DatabaseConfig,
  year: string,
  auditMeta: ArchiveAuditMeta,
  feeAllocationMode: 'EQUAL_SPLIT' | 'PRIMARY_ACCOUNT' = 'EQUAL_SPLIT'
): Promise<ArchiveYearCommitResult> {
  const res = await callArchiveAppsScript<ArchiveYearCommitResult>(config, {
    action: 'archiveCommitYear',
    year,
    feeAllocationMode,
    auditMeta,
  });
  invalidateHistoricalArchiveCache(year);
  return res;
}

export async function checkHistoricalArchiveChanges(
  config: DatabaseConfig,
  year: string,
  feeAllocationMode: 'EQUAL_SPLIT' | 'PRIMARY_ACCOUNT' = 'EQUAL_SPLIT'
): Promise<ArchiveChangeCheckResult> {
  return callArchiveAppsScript<ArchiveChangeCheckResult>(config, {
    action: 'archiveCheckChanges',
    year,
    feeAllocationMode,
  });
}

export async function applyHistoricalArchiveDelta(
  config: DatabaseConfig,
  year: string,
  auditMeta: ArchiveAuditMeta,
  feeAllocationMode: 'EQUAL_SPLIT' | 'PRIMARY_ACCOUNT' = 'EQUAL_SPLIT'
): Promise<ArchiveApplyDeltaResult> {
  const res = await callArchiveAppsScript<ArchiveApplyDeltaResult>(config, {
    action: 'archiveApplyDelta',
    year,
    feeAllocationMode,
    auditMeta,
  });
  invalidateHistoricalArchiveCache(year);
  return res;
}

export interface ArchiveCloseoutSyncItem {
  legacyRow: string;
  accountNo: string;
  year: string;
  month: string;
  migrationStatus?: string;
  payType?: string;
  rfpNo?: string;
  rfpDate?: string;
  rfpAmount?: string;
  rfpStatus?: string;
  rfpCancel?: string;
  cvNumber?: string;
  cvDate?: string;
  paymentDate?: string;
  orSummary?: string;
}

export interface ArchiveCloseoutSyncResult {
  updatedCount: number;
  skippedCount: number;
  tabName: string;
  syncedAt: string;
}

/**
 * Fast ~2s targeted delta push from Old DB Closeout Tracker into Archive_2026 (Code.gs v2.12.1).
 */
export async function syncCloseoutDeltaToArchive2026(
  config: DatabaseConfig,
  items: ArchiveCloseoutSyncItem[],
  auditMeta: ArchiveAuditMeta
): Promise<ArchiveCloseoutSyncResult> {
  const res = await callArchiveAppsScript<ArchiveCloseoutSyncResult>(config, {
    action: 'archiveSyncCloseoutDelta',
    items,
    auditMeta,
  });
  invalidateHistoricalArchiveCache('2026');
  return res;
}

export async function auditArchive2026Closeout(
  config: DatabaseConfig,
  feeAllocationMode: 'EQUAL_SPLIT' | 'PRIMARY_ACCOUNT' = 'EQUAL_SPLIT'
): Promise<ArchiveCloseoutAuditResult> {
  return callArchiveAppsScript<ArchiveCloseoutAuditResult>(config, {
    action: 'archiveAuditCloseout2026',
    feeAllocationMode,
  });
}

export async function executeArchive2026Closeout(
  config: DatabaseConfig,
  confirmPhrase: string,
  auditMeta: ArchiveAuditMeta,
  feeAllocationMode: 'EQUAL_SPLIT' | 'PRIMARY_ACCOUNT' = 'EQUAL_SPLIT'
): Promise<ArchiveCloseoutExecuteResult> {
  const res = await callArchiveAppsScript<ArchiveCloseoutExecuteResult>(config, {
    action: 'archiveCloseout2026',
    confirmPhrase,
    feeAllocationMode,
    auditMeta,
  });
  invalidateHistoricalArchiveCache('2026');
  return res;
}

export async function setHistoricalArchiveYearLock(
  config: DatabaseConfig,
  year: string,
  locked: boolean,
  auditMeta: ArchiveAuditMeta
): Promise<{ updated: boolean; manifestEntry: ArchiveManifestEntry }> {
  const res = await callArchiveAppsScript<{ updated: boolean; manifestEntry: ArchiveManifestEntry }>(
    config,
    {
      action: 'archiveSetYearLock',
      year,
      locked,
      auditMeta,
    }
  );
  invalidateHistoricalArchiveCache();
  return res;
}
