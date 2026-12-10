import {
  AccountLookupEntry,
  BillingWorkspaceSnapshot,
  DuplicateMatch,
  DuplicateSourceTab,
  ForProcessItem,
  OPERATIONAL_BILLING_TABS,
  SOA_ACTIVE_TRANSACTION_TYPES,
  SOA_CANCELLED_TYPE,
  SOA_MONTH_OPTIONS,
  SOA_SHEET_HEADERS,
  SoaFormValues,
  SoaRecord,
} from '../types/billing';
import { getAccessToken } from './googleAuth';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from './sheetsDatabase';

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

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

export function normalizeMonthName(rawMonth: string): string {
  const norm = (rawMonth || '').trim().toLowerCase();
  if (!norm) return '';
  return MONTH_ALIAS_MAP[norm] || rawMonth.trim();
}

export function normalizeYearValue(rawYear: string): string {
  const match = /\b(20\d{2})\b/.exec((rawYear || '').trim());
  return match ? match[1] : (rawYear || '').trim();
}

export function normalizeTypeKey(rawType: string): string {
  return (rawType || '').trim().toLowerCase();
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
  const cleaned = (raw || '').replace(/[₱$€,PHP\s]/gi, '').trim();
  if (!cleaned) return '';
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return '';
  return num.toFixed(2);
}

export function parseMoneyNumber(raw: string | undefined): number | null {
  const str = parseMoneyString(raw);
  if (!str) return null;
  const num = Number(str);
  return Number.isFinite(num) ? num : null;
}

export function formatPesoDisplay(raw: string | undefined): string {
  const num = parseMoneyNumber(raw);
  if (num === null) return '—';
  return `₱${num.toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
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

async function appsScriptPost<T>(
  appsScriptUrl: string,
  payload: Record<string, unknown>
): Promise<T> {
  const trimmed = appsScriptUrl.trim();
  if (!trimmed || !/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(trimmed)) {
    throw new Error(
      'A valid deployed Google Apps Script URL is required to access Utility Bill V2027.'
    );
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), 30000);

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
        'Apps Script sync timed out after 30 seconds. Republish Code.gs v2.1.1 (Manage deployments -> New version) to fix slow RichText reads on 1,000-row tabs.'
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

async function sheetsOAuthFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const token = getAccessToken();
  if (!token) {
    throw new Error('Google Sheets connection is required. Sign in with Google first.');
  }

  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Google Sheets operational request failed (HTTP ${response.status}).`);
  }

  return text ? (JSON.parse(text) as T) : ({} as T);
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

/* ======================= SNAPSHOT BUILDER ======================= */

async function readAllOperationalTabs(
  dbConfig: DatabaseConfig,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<Record<string, RawOperationalTabData>> {
  const sheetNames = [
    OPERATIONAL_BILLING_TABS.FOR_PROCESS,
    OPERATIONAL_BILLING_TABS.SOA,
    OPERATIONAL_BILLING_TABS.RFP_REQUEST,
    OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2025,
    OPERATIONAL_BILLING_TABS.LUT_ACCNTS,
    OPERATIONAL_BILLING_TABS.LUT_SITES,
    OPERATIONAL_BILLING_TABS.LUT_DROPDOWN,
  ];

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    return appsScriptPost<Record<string, RawOperationalTabData>>(dbConfig.appsScriptUrl, {
      action: 'opsReadMultiple',
      spreadsheetId,
      sheetNames,
      linkSheets: [OPERATIONAL_BILLING_TABS.FOR_PROCESS, OPERATIONAL_BILLING_TABS.SOA],
    });
  }

  // Google Sheets API v4 OAuth fallback (single batchGet)
  const query = sheetNames
    .map((name) => `ranges=${encodeURIComponent(`'${name.replace(/'/g, "''")}'!A1:AZ2000`)}`)
    .join('&');

  const batch = await sheetsOAuthFetch<{
    valueRanges?: Array<{ values?: string[][] }>;
  }>(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`);

  const results: Record<string, RawOperationalTabData> = {};
  sheetNames.forEach((name, i) => {
    const rawValues = batch.valueRanges?.[i]?.values || [];
    if (rawValues.length === 0) {
      results[name] = {
        sheetName: name,
        headerRowIndex: 1,
        headers: [],
        totalRows: 0,
        rows: [],
      };
      return;
    }

    const headers = rawValues[0].map((h) => (h || '').trim());
    const rows: RawSheetRow[] = [];
    for (let r = 1; r < rawValues.length; r++) {
      const vals = rawValues[r] || [];
      if (vals.some((c) => (c || '').trim() !== '')) {
        rows.push({ rowIndex: r + 1, values: vals });
      }
    }

    results[name] = {
      sheetName: name,
      headerRowIndex: 1,
      headers,
      totalRows: rows.length,
      rows,
    };
  });

  return results;
}

export async function fetchBillingWorkspaceSnapshot(
  dbConfig: DatabaseConfig,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<BillingWorkspaceSnapshot> {
  const tabs = await readAllOperationalTabs(dbConfig, spreadsheetId);

  const forProcessTab = tabs[OPERATIONAL_BILLING_TABS.FOR_PROCESS];
  const soaTab = tabs[OPERATIONAL_BILLING_TABS.SOA];
  const rfpTab = tabs[OPERATIONAL_BILLING_TABS.RFP_REQUEST];
  const migratedTab = tabs[OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2025];
  const lutAccntsTab = tabs[OPERATIONAL_BILLING_TABS.LUT_ACCNTS];
  const lutSitesTab = tabs[OPERATIONAL_BILLING_TABS.LUT_SITES];
  const lutDropdownTab = tabs[OPERATIONAL_BILLING_TABS.LUT_DROPDOWN];

  // 1. Parse LUT_Sites (Site -> Developer)
  const siteDeveloperMap = new Map<string, string>();
  if (lutSitesTab && lutSitesTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(lutSitesTab.headers);
    for (const row of lutSitesTab.rows) {
      const site = getCellByAliases(row, hIdx, ['Site', 'Site Code', 'Code']) || (row.values[0] || '').trim();
      const dev = getCellByAliases(row, hIdx, ['Developer', 'Company', 'Entity']) || (row.values[1] || '').trim();
      if (site && dev) {
        siteDeveloperMap.set(site.toLowerCase(), dev);
      }
    }
  }

  // 2. Parse LUT_Dropdown for Transaction Types (merged with exact user-specified screenshot list)
  const typeSet = new Set<string>(SOA_ACTIVE_TRANSACTION_TYPES);
  if (lutDropdownTab && lutDropdownTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(lutDropdownTab.headers);
    const typeCol =
      hIdx.get('transactiontype') ??
      hIdx.get('soatype') ??
      hIdx.get('type');
    if (typeCol !== undefined) {
      for (const row of lutDropdownTab.rows) {
        const val = (row.values[typeCol] || '').trim();
        if (val && val.toLowerCase() !== SOA_CANCELLED_TYPE.toLowerCase()) {
          typeSet.add(val);
        }
      }
    }
  }
  const transactionTypes = Array.from(typeSet);

  // 3. Build duplicate index from RFP_Request and Migrated_Bills_2025
  const duplicateIndex = new Map<string, DuplicateMatch[]>();
  const rfpSoaIdMap = new Map<string, string>(); // normalized SOA ID -> RFP Reference
  const rfpComboMap = new Map<string, string>(); // duplicateKey -> RFP Reference

  let rfpCount = 0;
  if (rfpTab && rfpTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(rfpTab.headers);
    for (const row of rfpTab.rows) {
      const rfpRef =
        getCellByAliases(row, hIdx, ['RFP ID', 'RFP_ID', 'RFP No', 'Request ID', 'Control No']) ||
        `RFP Row #${row.rowIndex}`;
      const soaId = getCellByAliases(row, hIdx, ['SOA ID', 'SOA_ID', 'SOA Ref', 'SOA']);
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

      // Ignore cancelled RFP rows if status column explicitly says Cancelled
      const status = getCellByAliases(row, hIdx, ['Status', 'RFP Status']).toLowerCase();
      if (status === 'cancelled' || status === 'canceled' || status === 'void') {
        continue;
      }

      if (soaId || accountNo) {
        rfpCount += 1;
      }

      if (soaId) {
        rfpSoaIdMap.set(soaId.trim().toLowerCase(), rfpRef);
      }

      const key = buildDuplicateKey(accountNo, year, month, type);
      if (key) {
        rfpComboMap.set(key, rfpRef);
        addDuplicateToIndex(duplicateIndex, key, {
          source: 'RFP_Request',
          referenceId: rfpRef,
          rowIndex: row.rowIndex,
          accountNo: extractBaseAccountNo(accountNo),
          year,
          month,
          type,
        });
      }
    }
  }

  let migratedCount = 0;
  if (migratedTab && migratedTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(migratedTab.headers);
    for (const row of migratedTab.rows) {
      const refId =
        getCellByAliases(row, hIdx, ['SOA ID', 'Request ID', 'RFP ID', 'ID', 'Ref']) ||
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

      if (accountNo) {
        migratedCount += 1;
      }

      const key = buildDuplicateKey(accountNo, year, month, type);
      if (key) {
        addDuplicateToIndex(duplicateIndex, key, {
          source: 'Migrated_Bills_2025',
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

  // 4. Parse LUT_Accnts early so SOA records can resolve Biller (Payee) for sorting & display
  const accountLookupMap = new Map<string, AccountLookupEntry>();
  if (lutAccntsTab && lutAccntsTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(lutAccntsTab.headers);
    for (const row of lutAccntsTab.rows) {
      const composite = getCellByAliases(row, hIdx, ['Account Number', 'Composite Account']);
      const acc =
        getCellByAliases(row, hIdx, ['AccountNo', 'Account No', 'Account_No']) ||
        extractBaseAccountNo(composite);
      const site = getCellByAliases(row, hIdx, ['Site', 'Site Code']);
      const payee = getCellByAliases(row, hIdx, ['Payee', 'Biller', 'Utility', 'Provider']);
      const developer =
        getCellByAliases(row, hIdx, ['Developer']) ||
        (site ? siteDeveloperMap.get(site.toLowerCase()) || '' : '');

      if (acc) {
        accountLookupMap.set(normalizeAccountKey(acc), {
          accountNo: extractBaseAccountNo(acc),
          compositeAccount: composite || acc,
          site,
          payee,
          developer,
        });
      }
    }
  }

  // 5. Parse SOA tab (exact 16 columns A:P)
  const soaAll: SoaRecord[] = [];
  const encodedSoaByRequestId = new Map<string, string>();

  if (soaTab && soaTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(soaTab.headers);
    for (const row of soaTab.rows) {
      const soaId = getCellByAliases(row, hIdx, ['SOA ID', 'SOA_ID']) || (row.values[0] || '').trim();
      const type = getCellByAliases(row, hIdx, ['Type', 'Transaction Type']) || (row.values[1] || '').trim();
      const year = normalizeYearValue(getCellByAliases(row, hIdx, ['Year']) || (row.values[2] || '').trim());
      const month = normalizeMonthName(getCellByAliases(row, hIdx, ['Month']) || (row.values[3] || '').trim());
      const accountNo = getCellByAliases(row, hIdx, ['Account No', 'Account_No', 'AccountNo']) || (row.values[4] || '').trim();
      const link = getCellByAliases(row, hIdx, ['Link', 'Drive Folder Link'], true) || (row.values[5] || '').trim();
      const developer = getCellByAliases(row, hIdx, ['Developer']) || (row.values[6] || '').trim();
      const fromRaw = getCellByAliases(row, hIdx, ['From', 'Cycle From']) || (row.values[7] || '').trim();
      const toRaw = getCellByAliases(row, hIdx, ['To', 'Cycle To']) || (row.values[8] || '').trim();
      const dueDateRaw = getCellByAliases(row, hIdx, ['Due Date']) || (row.values[9] || '').trim();
      const graceRaw = getCellByAliases(row, hIdx, ['Grace Period']) || (row.values[10] || '').trim();
      const consumption = getCellByAliases(row, hIdx, ['Consumption']) || (row.values[11] || '').trim();
      const arrear = parseMoneyString(getCellByAliases(row, hIdx, ['Arrear', 'Arrears']) || (row.values[12] || '').trim());
      const currentDue = parseMoneyString(getCellByAliases(row, hIdx, ['Current Due', 'Current Amount']) || (row.values[13] || '').trim());
      const amountBeforeDue = parseMoneyString(getCellByAliases(row, hIdx, ['Amount Before Due']) || (row.values[14] || '').trim());
      const totalDue = parseMoneyString(getCellByAliases(row, hIdx, ['Total Due', 'Total Amount']) || (row.values[15] || '').trim());

      if (!soaId && !accountNo && !totalDue) continue;

      const isCancelled = type.trim().toLowerCase() === SOA_CANCELLED_TYPE.toLowerCase();
      const comboKey = buildDuplicateKey(accountNo, year, month, type);

      const matchedRfpRef =
        (soaId ? rfpSoaIdMap.get(soaId.trim().toLowerCase()) : undefined) ||
        (comboKey ? rfpComboMap.get(comboKey) : undefined) ||
        null;

      const lookupEntry = accountLookupMap.get(normalizeAccountKey(accountNo));
      const inferredCompositeBiller = accountNo.includes('_')
        ? accountNo.split('_').slice(2).join('_').trim()
        : '';

      const record: SoaRecord = {
        rowIndex: row.rowIndex,
        soaId,
        type,
        year,
        month,
        accountNo,
        biller: lookupEntry?.payee || inferredCompositeBiller,
        link,
        developer,
        from: parseSheetDateToIso(fromRaw) || fromRaw,
        to: parseSheetDateToIso(toRaw) || toRaw,
        dueDate: parseSheetDateToIso(dueDateRaw) || dueDateRaw,
        gracePeriod: parseSheetDateToIso(graceRaw) || graceRaw,
        consumption,
        arrear,
        currentDue,
        amountBeforeDue,
        totalDue,
        isCancelled,
        hasRfp: Boolean(matchedRfpRef),
        matchedRfpRef,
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

  // 6. Parse For_Process tab (read-only QUERY-generated tab, A:P)
  const forProcessAll: ForProcessItem[] = [];
  if (forProcessTab && forProcessTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(forProcessTab.headers);
    for (const row of forProcessTab.rows) {
      const requestId = getCellByAliases(row, hIdx, ['Request ID']) || (row.values[0] || '').trim();
      const compositeAccount =
        getCellByAliases(row, hIdx, ['Account Number']) || (row.values[1] || '').trim();
      const driveLink =
        getCellByAliases(row, hIdx, ['Drive Folder Link', 'Link'], true) ||
        (row.values[2] || '').trim();
      const accountNo =
        getCellByAliases(row, hIdx, ['AccountNo', 'Account No']) ||
        extractBaseAccountNo(compositeAccount);
      const site = getCellByAliases(row, hIdx, ['Site']) || (row.values[4] || '').trim();
      const payee = getCellByAliases(row, hIdx, ['Payee', 'Biller']) || (row.values[5] || '').trim();
      const developer =
        getCellByAliases(row, hIdx, ['Developer']) ||
        (row.values[6] || '').trim() ||
        (site ? siteDeveloperMap.get(site.toLowerCase()) || '' : '');

      if (!requestId && !accountNo && !compositeAccount) continue;

      const rawCycleFrom = getCellByAliases(row, hIdx, ['Cycle From']) || (row.values[7] || '').trim();
      const rawCycleTo = getCellByAliases(row, hIdx, ['Cycle To']) || (row.values[8] || '').trim();
      const rawAiDueDate = getCellByAliases(row, hIdx, ['AI Due Date', 'Due Date']) || (row.values[9] || '').trim();
      const rawGracePeriod = getCellByAliases(row, hIdx, ['Grace Period']) || (row.values[10] || '').trim();
      const rawConsumption = getCellByAliases(row, hIdx, ['Consumption']) || (row.values[11] || '').trim();
      const rawArrears = getCellByAliases(row, hIdx, ['Arrears', 'Arrear']) || (row.values[12] || '').trim();
      const rawCurrentAmount =
        getCellByAliases(row, hIdx, ['Current Amount', 'Current Due']) || (row.values[13] || '').trim();
      const rawTotalAmount =
        getCellByAliases(row, hIdx, ['Total Amount', 'Total Due']) || (row.values[14] || '').trim();
      const rawAmountBeforeDue =
        getCellByAliases(row, hIdx, ['Amount Before Due']) || (row.values[15] || '').trim();

      const unreadableFields: string[] = [];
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
      const prefillAmountBeforeDue = parseMoneyString(rawAmountBeforeDue);
      const prefillTotalDue = parseMoneyString(rawTotalAmount);

      const { year: inferredYear, month: inferredMonth } = inferPeriodFromForProcess(
        requestId,
        prefillTo,
        prefillDueDate,
        prefillFrom
      );
      const inferredType = 'Bills';

      // Arithmetic anomaly detection
      const arrNum = parseMoneyNumber(prefillArrear) ?? 0;
      const curNum = parseMoneyNumber(prefillCurrentDue);
      const totNum = parseMoneyNumber(prefillTotalDue);
      const hasMathWarning =
        curNum !== null && totNum !== null && Math.abs(arrNum + curNum - totNum) > 0.05;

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

      // Register account for manual SOA autocomplete & enrich SOA biller
      if (accountNo && !accountLookupMap.has(normalizeAccountKey(accountNo))) {
        accountLookupMap.set(normalizeAccountKey(accountNo), {
          accountNo,
          compositeAccount: compositeAccount || accountNo,
          site,
          payee,
          developer,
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

  // Backfill SOA biller from For_Process accounts when LUT_Accnts didn't have it
  for (const soa of soaAll) {
    if (!soa.biller) {
      const found = accountLookupMap.get(normalizeAccountKey(soa.accountNo));
      if (found?.payee) {
        soa.biller = found.payee;
      }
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

  // Pane 3: Encoded SOA without RFP_Request, sorted by Biller -> Developer
  const soaWithoutRfp = soaAll
    .filter((record) => !record.hasRfp)
    .sort((a, b) =>
      sortByBillerThenDeveloper(
        { biller: a.biller, developer: a.developer, accountNo: a.accountNo },
        { biller: b.biller, developer: b.developer, accountNo: b.accountNo }
      )
    );

  return {
    forProcessAll,
    forProcessQueue,
    forProcessDuplicates,
    soaAll,
    soaWithoutRfp,
    rfpCount,
    migratedCount,
    duplicateIndex,
    accountLookups: Array.from(accountLookupMap.values()).sort((a, b) =>
      a.accountNo.localeCompare(b.accountNo)
    ),
    transactionTypes,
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
  if (type.trim().toLowerCase() === SOA_CANCELLED_TYPE.toLowerCase()) return [];

  const key = buildDuplicateKey(accountNo, year, month, type);
  if (!key) return [];
  const matches = snapshot.duplicateIndex.get(key) || [];
  if (excludeSoaRowIndex === undefined) return matches;

  return matches.filter((m) => !(m.source === 'SOA' && m.rowIndex === excludeSoaRowIndex));
}

/* ======================= WRITE OPERATIONS (SOA & FOR_PROCESS) ======================= */

function formatOptionalNumericForSheet(raw: string): number | string {
  const cleaned = parseMoneyString(raw);
  if (!cleaned) return '';
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : '';
}

/**
 * Builds the exact header-mapped record for `SOA` (A:P), safely handling the O/P column swap.
 */
function buildSoaRecordPayload(form: SoaFormValues): Record<string, string | number> {
  const yearNum = Number(normalizeYearValue(form.year));
  return {
    'SOA ID': form.soaId.trim(),
    Type: form.type.trim(),
    Year: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : form.year.trim(),
    Month: normalizeMonthName(form.month),
    'Account No': form.accountNo.trim(),
    Link: form.link.trim(),
    Developer: form.developer.trim(),
    From: formatIsoDateForSheet(form.from),
    To: formatIsoDateForSheet(form.to),
    'Due Date': formatIsoDateForSheet(form.dueDate),
    'Grace Period': formatIsoDateForSheet(form.gracePeriod),
    Consumption: form.consumption.trim(),
    Arrear: formatOptionalNumericForSheet(form.arrear),
    'Current Due': formatOptionalNumericForSheet(form.currentDue),
    'Amount Before Due': formatOptionalNumericForSheet(form.amountBeforeDue),
    'Total Due': formatOptionalNumericForSheet(form.totalDue),
  };
}

function buildSoaRowValuesArray(record: Record<string, string | number>): Array<string | number> {
  return SOA_SHEET_HEADERS.map((header) => record[header] ?? '');
}

export async function appendSoaRecord(
  dbConfig: DatabaseConfig,
  form: SoaFormValues,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<{ rowIndex: number }> {
  const record = buildSoaRecordPayload(form);

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    const res = await appsScriptPost<{ rowIndex: number }>(dbConfig.appsScriptUrl, {
      action: 'opsAppendRow',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.SOA,
      record,
    });
    return { rowIndex: res.rowIndex };
  }

  const rowValues = buildSoaRowValuesArray(record);
  const res = await sheetsOAuthFetch<{ updates?: { updatedRange?: string } }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      `'${OPERATIONAL_BILLING_TABS.SOA}'!A:P`
    )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      body: JSON.stringify({ values: [rowValues] }),
    }
  );
  const rangeMatch = /![A-Z]+(\d+)/i.exec(res.updates?.updatedRange || '');
  return { rowIndex: rangeMatch ? Number(rangeMatch[1]) : 2 };
}

export async function updateSoaRecord(
  dbConfig: DatabaseConfig,
  rowIndex: number,
  form: SoaFormValues,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<void> {
  const record = buildSoaRecordPayload(form);

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsUpdateRow',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.SOA,
      rowIndex,
      record,
    });
    return;
  }

  const rowValues = buildSoaRowValuesArray(record);
  await sheetsOAuthFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      `'${OPERATIONAL_BILLING_TABS.SOA}'!A${rowIndex}:P${rowIndex}`
    )}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [rowValues] }),
    }
  );
}

export async function cancelSoaRecord(
  dbConfig: DatabaseConfig,
  rowIndex: number,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<void> {
  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsUpdateRow',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.SOA,
      rowIndex,
      record: { Type: SOA_CANCELLED_TYPE },
    });
    return;
  }

  await sheetsOAuthFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      `'${OPERATIONAL_BILLING_TABS.SOA}'!B${rowIndex}`
    )}?valueInputOption=RAW`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [[SOA_CANCELLED_TYPE]] }),
    }
  );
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
