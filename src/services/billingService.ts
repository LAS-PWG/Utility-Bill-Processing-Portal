import {
  AccountLookupEntry,
  BillingWorkspaceSnapshot,
  DEFAULT_ONLINE_PAYMENT_HEADERS,
  DuplicateMatch,
  ForProcessItem,
  OPERATIONAL_BILLING_TABS,
  OnlinePaymentOverride,
  OnlinePaymentRecord,
  PayMethodLookupEntry,
  SOA_ACTIVE_TRANSACTION_TYPES,
  SOA_CANCELLED_TYPE,
  SOA_MONTH_OPTIONS,
  SOA_SHEET_HEADERS,
  SoaFormValues,
  SoaRecord,
  isCancelledSoaType,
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
  return snapshot;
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

function indexToColumnLetter(index: number): string {
  let n = index;
  let letter = '';
  while (n >= 0) {
    letter = String.fromCharCode((n % 26) + 65) + letter;
    n = Math.floor(n / 26) - 1;
  }
  return letter || 'A';
}

async function readAllOperationalTabs(
  dbConfig: DatabaseConfig,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  bypassCache = false
): Promise<Record<string, RawOperationalTabData>> {
  const sheetNames = [
    OPERATIONAL_BILLING_TABS.FOR_PROCESS,
    OPERATIONAL_BILLING_TABS.SOA,
    OPERATIONAL_BILLING_TABS.RFP_REQUEST,
    OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2025,
    OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
    OPERATIONAL_BILLING_TABS.IR_SITE_SUB,
    OPERATIONAL_BILLING_TABS.LUT_ACCNTS,
    OPERATIONAL_BILLING_TABS.LUT_SITES,
    OPERATIONAL_BILLING_TABS.LUT_DROPDOWN,
  ];

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    return appsScriptPost<Record<string, RawOperationalTabData>>(dbConfig.appsScriptUrl, {
      action: 'opsReadMultiple',
      spreadsheetId,
      sheetNames,
      bypassCache,
      linkSheets: [
        OPERATIONAL_BILLING_TABS.FOR_PROCESS,
        OPERATIONAL_BILLING_TABS.SOA,
        OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
      ],
    });
  }

  // Google Sheets API v4 OAuth fallback (single batchGet; gracefully handles missing optional tab)
  const fetchBatch = async (names: string[]) => {
    const query = names
      .map((name) => `ranges=${encodeURIComponent(`'${name.replace(/'/g, "''")}'!A1:AZ2000`)}`)
      .join('&');
    return sheetsOAuthFetch<{
      valueRanges?: Array<{ values?: string[][] }>;
    }>(`${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${query}`);
  };

  let requestedNames = sheetNames;
  let batch: { valueRanges?: Array<{ values?: string[][] }> };
  let onlineTabMissingInOAuth = false;

  try {
    batch = await fetchBatch(requestedNames);
  } catch {
    // Retry without Online_Payment if that tab has not been created yet
    requestedNames = sheetNames.filter((n) => n !== OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT);
    onlineTabMissingInOAuth = true;
    batch = await fetchBatch(requestedNames);
  }

  const results: Record<string, RawOperationalTabData> = {};
  requestedNames.forEach((name, i) => {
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

  if (onlineTabMissingInOAuth) {
    results[OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT] = {
      sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
      missing: true,
      headerRowIndex: 1,
      headers: [],
      totalRows: 0,
      rows: [],
    };
  }

  return results;
}

export async function fetchBillingWorkspaceSnapshot(
  dbConfig: DatabaseConfig,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  options?: { forceRefresh?: boolean }
): Promise<BillingWorkspaceSnapshot> {
  const forceRefresh = Boolean(options?.forceRefresh);
  const cacheKey = buildSnapshotCacheKey(dbConfig, spreadsheetId);

  if (
    !forceRefresh &&
    cachedSnapshotKey === cacheKey &&
    cachedSnapshotValue &&
    Date.now() - cachedSnapshotAt < SNAPSHOT_CACHE_TTL_MS
  ) {
    return cachedSnapshotValue;
  }

  if (!forceRefresh && inflightSnapshotKey === cacheKey && inflightSnapshotPromise) {
    return inflightSnapshotPromise;
  }

  const runFetch = async (): Promise<BillingWorkspaceSnapshot> => {
    const tabs = await readAllOperationalTabs(dbConfig, spreadsheetId, forceRefresh);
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
  const migratedTab = tabs[OPERATIONAL_BILLING_TABS.MIGRATED_BILLS_2025];
  const onlinePaymentTab = tabs[OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT];
  const irSiteSubTab = tabs[OPERATIONAL_BILLING_TABS.IR_SITE_SUB];
  const lutAccntsTab = tabs[OPERATIONAL_BILLING_TABS.LUT_ACCNTS];
  const lutSitesTab = tabs[OPERATIONAL_BILLING_TABS.LUT_SITES];
  const lutDropdownTab = tabs[OPERATIONAL_BILLING_TABS.LUT_DROPDOWN];

  // 1. Parse LUT_Sites (Col A = SiteCode, Col B = SiteName, Col C = Developer)
  const siteDeveloperMap = new Map<string, string>();
  if (lutSitesTab && lutSitesTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(lutSitesTab.headers);
    for (const row of lutSitesTab.rows) {
      const site =
        getCellByAliases(row, hIdx, ['SiteCode', 'Site Code', 'Site', 'Code']) ||
        (row.values[0] || '').trim();
      const dev =
        getCellByAliases(row, hIdx, ['Developer', 'Company', 'Entity']) ||
        (row.values[2] || '').trim() ||
        (row.values[1] || '').trim();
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

  const transactionTypes =
    colATypes.length > 0 ? colATypes : Array.from(SOA_ACTIVE_TRANSACTION_TYPES);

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

      // Ignore cancelled RFP rows if RFP Cancel (Col V) or RFP Status (Col W) marks it cancelled
      const status = getCellByAliases(row, hIdx, ['RFP Status', 'Status']).toLowerCase();
      const rfpCancel = getCellByAliases(row, hIdx, ['RFP Cancel', 'Cancel']).toLowerCase();
      if (
        isCancelledSoaType(status) ||
        status === 'void' ||
        isCancelledSoaType(rfpCancel) ||
        rfpCancel === 'yes' ||
        rfpCancel === 'true' ||
        rfpCancel === '1' ||
        rfpCancel === 'x'
      ) {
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

  // 4. Parse Online_Payment tab so SOA records know if they are already queued for online payment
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

      if (!soaId && !accountNo && !payee && !totalDue) continue;

      if (soaId) {
        onlinePaymentSoaIds.add(soaId.trim().toLowerCase());
      }
      const combo = buildDuplicateKey(accountNo, year, month, type || 'Bills');
      if (combo) {
        onlinePaymentCombos.add(combo);
      }

      onlinePaymentRows.push({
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
        cells,
      });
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

  // Parse LUT_Accnts (Col F = Site, Col I = Biller, Col K = AccountRef, Col L = AccountNo, Col M = AccountNoAlt)
  if (lutAccntsTab && lutAccntsTab.rows.length > 0) {
    const hIdx = buildHeaderIndex(lutAccntsTab.headers);
    for (const row of lutAccntsTab.rows) {
      const composite = getCellByAliases(row, hIdx, ['AccountRef', 'Account Number', 'Composite Account']);
      const acc =
        getCellByAliases(row, hIdx, ['AccountNo', 'Account No', 'Account_No']) ||
        extractBaseAccountNo(composite);
      const accAlt = getCellByAliases(row, hIdx, ['AccountNoAlt', 'Alt Account']);
      const site = getCellByAliases(row, hIdx, ['Site', 'SiteCode', 'Site Code']);
      const payee = getCellByAliases(row, hIdx, ['Biller', 'Payee', 'Utility', 'Provider']);
      const developer =
        getCellByAliases(row, hIdx, ['Developer']) ||
        (site ? siteDeveloperMap.get(site.toLowerCase()) || '' : '');

      const entry: AccountLookupEntry | null = acc
        ? {
            accountNo: extractBaseAccountNo(acc),
            compositeAccount: composite || acc,
            site,
            payee,
            developer,
          }
        : null;

      if (entry) {
        accountLookupMap.set(normalizeAccountKey(acc), entry);
        if (accAlt) {
          accountLookupMap.set(normalizeAccountKey(accAlt), entry);
        }
      }
    }
  }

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
      const comboKey = buildDuplicateKey(accountNo, year, month, type);

      const matchedRfpRef =
        (soaId ? rfpSoaIdMap.get(soaId.trim().toLowerCase()) : undefined) ||
        (comboKey ? rfpComboMap.get(comboKey) : undefined) ||
        null;

      const isInOnlinePayment =
        (soaId ? onlinePaymentSoaIds.has(soaId.trim().toLowerCase()) : false) ||
        (comboKey ? onlinePaymentCombos.has(comboKey) : false);

      const reqMatch = soaId ? requestIdBillerMap.get(soaId.trim().toLowerCase()) : undefined;
      const lookupEntry = accountLookupMap.get(normalizeAccountKey(accountNo));
      const inferredCompositeSite = accountNo.includes('_')
        ? (accountNo.split('_')[1] || '').trim()
        : '';
      const inferredCompositeBiller = accountNo.includes('_')
        ? accountNo.split('_').slice(2).join('_').trim()
        : '';
      const resolvedPayee =
        explicitPayee || reqMatch?.payee || lookupEntry?.payee || inferredCompositeBiller;
      const resolvedSite =
        explicitSite || reqMatch?.site || lookupEntry?.site || inferredCompositeSite;
      const resolvedDateSubmitted = isNotOnBillOrBlank(explicitDateSubmittedRaw)
        ? reqMatch?.dateSubmitted || ''
        : parseSheetDateToIso(explicitDateSubmittedRaw) ||
          explicitDateSubmittedRaw ||
          reqMatch?.dateSubmitted ||
          '';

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
        recommendedPayType: lookupRecommendedPayMethod(resolvedPayee, recommendedPayMethodMap),
        isCancelled,
        hasRfp: Boolean(matchedRfpRef),
        matchedRfpRef,
        isInOnlinePayment,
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
      const prefillAmountBeforeDue = parseMoneyString(rawAmountBeforeDue);
      const prefillTotalDue = parseMoneyString(rawTotalAmount);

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

  return {
    forProcessAll,
    forProcessQueue,
    forProcessDuplicates,
    soaAll,
    soaWithoutRfp,
    soaHeaders,
    onlinePaymentRows,
    onlinePaymentHeaders,
    onlinePaymentTabMissing,
    onlinePaymentHeadersEmpty,
    rfpCount,
    migratedCount,
    duplicateIndex,
    accountLookups: Array.from(accountLookupMap.values()).sort((a, b) =>
      a.accountNo.localeCompare(b.accountNo)
    ),
    transactionTypes,
    recommendedPayMethodMap,
    payMethodLookups,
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

  const key = buildDuplicateKey(accountNo, year, month, type);
  if (!key) return [];
  const matches = snapshot.duplicateIndex.get(key) || [];
  if (excludeSoaRowIndex === undefined) return matches;

  return matches.filter((m) => !(m.source === 'SOA' && m.rowIndex === excludeSoaRowIndex));
}

/* ======================= WRITE OPERATIONS (SOA & ONLINE_PAYMENT) ======================= */

function formatOptionalNumericForSheet(raw: string): number | string {
  const cleaned = parseMoneyString(raw);
  if (!cleaned) return '';
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : '';
}

function mapCanonicalFieldsToLiveHeaders(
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

  return mapCanonicalFieldsToLiveHeaders(
    liveHeaders && liveHeaders.length > 0 ? liveHeaders : Array.from(SOA_SHEET_HEADERS),
    specs
  );
}

function buildRowValuesFromHeaders(
  headers: string[],
  record: Record<string, string | number>
): Array<string | number> {
  return headers.map((header) => record[header] ?? '');
}

export async function appendSoaRecord(
  dbConfig: DatabaseConfig,
  form: SoaFormValues,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  liveHeaders?: string[]
): Promise<{ rowIndex: number }> {
  const effectiveHeaders =
    liveHeaders && liveHeaders.length > 0 ? liveHeaders : Array.from(SOA_SHEET_HEADERS);
  const record = buildSoaRecordPayload(form, effectiveHeaders);

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    const res = await appsScriptPost<{ rowIndex: number }>(dbConfig.appsScriptUrl, {
      action: 'opsAppendRow',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.SOA,
      record,
      headers: effectiveHeaders,
    });
    return { rowIndex: res.rowIndex };
  }

  const rowValues = buildRowValuesFromHeaders(effectiveHeaders, record);
  const endCol = indexToColumnLetter(effectiveHeaders.length - 1);
  const res = await sheetsOAuthFetch<{ updates?: { updatedRange?: string } }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      `'${OPERATIONAL_BILLING_TABS.SOA}'!A:${endCol}`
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
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  liveHeaders?: string[]
): Promise<void> {
  const effectiveHeaders =
    liveHeaders && liveHeaders.length > 0 ? liveHeaders : Array.from(SOA_SHEET_HEADERS);
  const record = buildSoaRecordPayload(form, effectiveHeaders);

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

  const rowValues = buildRowValuesFromHeaders(effectiveHeaders, record);
  const endCol = indexToColumnLetter(effectiveHeaders.length - 1);
  await sheetsOAuthFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      `'${OPERATIONAL_BILLING_TABS.SOA}'!A${rowIndex}:${endCol}${rowIndex}`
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
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  liveHeaders?: string[]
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

  const headers =
    liveHeaders && liveHeaders.length > 0 ? liveHeaders : Array.from(SOA_SHEET_HEADERS);
  const typeIdx = buildHeaderIndex(headers).get('type') ?? buildHeaderIndex(headers).get('transactiontype') ?? 1;
  const colLetter = indexToColumnLetter(typeIdx);

  await sheetsOAuthFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      `'${OPERATIONAL_BILLING_TABS.SOA}'!${colLetter}${rowIndex}`
    )}?valueInputOption=RAW`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [[SOA_CANCELLED_TYPE]] }),
    }
  );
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
  const yearNum = Number(normalizeYearValue(soa.year));
  const effectiveDueDate = override?.dueDate !== undefined ? override.dueDate : soa.dueDate;
  const effectiveAmountBeforeDue =
    override?.amountBeforeDue !== undefined ? override.amountBeforeDue : soa.amountBeforeDue;
  const effectiveTotalDue = override?.totalDue !== undefined ? override.totalDue : soa.totalDue;
  const effectivePayType =
    override?.payType !== undefined && override.payType.trim()
      ? override.payType.trim()
      : soa.recommendedPayType || 'Online';
  const effectiveStatus =
    override?.status !== undefined && override.status.trim()
      ? override.status.trim()
      : 'Pending';

  const specs: Array<{ aliases: string[]; value: string | number }> = [
    { aliases: ['SOA ID', 'SOA_ID', 'SOA Ref', 'SOA', 'Reference ID', 'Request ID'], value: soa.soaId },
    { aliases: ['Type', 'Transaction Type', 'SOA Type', 'Bill Type'], value: soa.type },
    {
      aliases: ['Year', 'Billing Year'],
      value: Number.isFinite(yearNum) && yearNum >= 2000 ? yearNum : soa.year,
    },
    { aliases: ['Month', 'Billing Month'], value: normalizeMonthName(soa.month) },
    { aliases: ['Period', 'Billing Period'], value: `${normalizeMonthName(soa.month)} ${soa.year}`.trim() },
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
        records: payloads,
        headers: effectiveHeaders,
        createIfMissing: true,
      }
    );
    return {
      createdCount: res.createdCount ?? payloads.length,
      startRowIndex: res.startRowIndex ?? 2,
    };
  }

  const rowsMatrix: Array<Array<string | number>> = payloads.map((rec) =>
    buildRowValuesFromHeaders(effectiveHeaders, rec)
  );
  if (options?.needsHeaderRow) {
    rowsMatrix.unshift(effectiveHeaders);
  }
  const endCol = indexToColumnLetter(effectiveHeaders.length - 1);
  const res = await sheetsOAuthFetch<{ updates?: { updatedRange?: string } }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      `'${OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT}'!A:${endCol}`
    )}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      body: JSON.stringify({ values: rowsMatrix }),
    }
  );
  const rangeMatch = /![A-Z]+(\d+)/i.exec(res.updates?.updatedRange || '');
  const baseRow = rangeMatch ? Number(rangeMatch[1]) : 2;
  return {
    createdCount: payloads.length,
    startRowIndex: options?.needsHeaderRow ? baseRow + 1 : baseRow,
  };
}

function buildOnlinePaymentPatchRecord(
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

  if (dbConfig.mode === 'apps_script' && dbConfig.appsScriptUrl) {
    await appsScriptPost(dbConfig.appsScriptUrl, {
      action: 'opsUpdateRow',
      spreadsheetId,
      sheetName: OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT,
      rowIndex: existingRow.rowIndex,
      record: patchRecord,
    });
    return;
  }

  const rowValues = effectiveHeaders.map((header) =>
    Object.prototype.hasOwnProperty.call(patchRecord, header)
      ? patchRecord[header]
      : existingRow.cells[header] ?? ''
  );
  const endCol = indexToColumnLetter(effectiveHeaders.length - 1);
  await sheetsOAuthFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(
      `'${OPERATIONAL_BILLING_TABS.ONLINE_PAYMENT}'!A${existingRow.rowIndex}:${endCol}${existingRow.rowIndex}`
    )}?valueInputOption=USER_ENTERED`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [rowValues] }),
    }
  );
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
    link: form.link.trim(),
    developer: form.developer.trim(),
    from: form.from.trim(),
    to: form.to.trim(),
    dueDate: form.dueDate.trim(),
    gracePeriod: form.gracePeriod.trim(),
    consumption: form.consumption.trim(),
    arrear: parseMoneyString(form.arrear),
    currentDue: parseMoneyString(form.currentDue),
    amountBeforeDue: parseMoneyString(form.amountBeforeDue),
    totalDue: parseMoneyString(form.totalDue),
    recommendedPayType: lookupRecommendedPayMethod(
      form.payee.trim(),
      snapshot.recommendedPayMethodMap
    ),
    isCancelled,
    hasRfp: false,
    matchedRfpRef: null,
    isInOnlinePayment: false,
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
      link: form.link.trim(),
      developer: form.developer.trim(),
      from: form.from.trim(),
      to: form.to.trim(),
      dueDate: form.dueDate.trim(),
      gracePeriod: form.gracePeriod.trim(),
      consumption: form.consumption.trim(),
      arrear: parseMoneyString(form.arrear),
      currentDue: parseMoneyString(form.currentDue),
      amountBeforeDue: parseMoneyString(form.amountBeforeDue),
      totalDue: parseMoneyString(form.totalDue),
      recommendedPayType: lookupRecommendedPayMethod(payee, snapshot.recommendedPayMethodMap),
      isCancelled,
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

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    soaAll,
    soaWithoutRfp,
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
    rec.rowIndex === rowIndex ? { ...rec, type: SOA_CANCELLED_TYPE, isCancelled: true } : rec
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
        : soa.recommendedPayType || 'Online';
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
    return {
      rowIndex: startRowIndex + idx,
      soaId: soa.soaId,
      type: soa.type,
      year: soa.year,
      month: soa.month,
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

  const soaAll = snapshot.soaAll.map((rec) =>
    addedRowIndices.has(rec.rowIndex) ? { ...rec, isInOnlinePayment: true } : rec
  );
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

  const next: BillingWorkspaceSnapshot = {
    ...snapshot,
    onlinePaymentRows,
    loadedAt: new Date().toISOString(),
  };
  return storeBillingSnapshotCache(dbConfig, spreadsheetId, next);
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
