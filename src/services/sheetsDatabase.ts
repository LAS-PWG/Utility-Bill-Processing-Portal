import {
  ACCESS_LEVELS,
  DEFAULTS_SHEET_HEADERS,
  DEFAULTS_SHEET_NAME,
  DEFAULT_SPREADSHEET_ID,
  INITIAL_ACCESS_LEVEL_DEFAULTS,
  USERS_SHEET_HEADERS,
  USERS_SHEET_NAME,
  isValidAccessLevel,
  parseModuleList,
  serializeModuleList,
} from '../config/modules';
import {
  AccessLevel,
  AccessLevelDefaultsMap,
  ConnectionMode,
  ModuleKey,
  PortalUser,
  SpreadsheetInspection,
  UserStatus,
} from '../types/portal';
import { AuditWriteMeta } from '../types/audit';
import { buildAuditMeta } from './auditLogService';
async function getAccessToken(): Promise<string> {
  throw new Error('Google Sign-In OAuth mode is disabled. Use the Apps Script Bridge.');
}

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export interface DatabaseConfig {
  mode: ConnectionMode;
  spreadsheetId: string;
  usersSheetName: string;
  appsScriptUrl: string;
}

export interface FullDirectorySnapshot {
  inspection: SpreadsheetInspection;
  users: PortalUser[];
  defaultsMap: AccessLevelDefaultsMap;
}

// Track Apps Script URLs that don't yet support v1.1.0 `syncAll` so fallback skips probing next time.
const legacyAppsScriptUrls = new Set<string>();
// Deduplicate overlapping directory syncs for the exact same target config.
const inFlightSyncs = new Map<string, Promise<FullDirectorySnapshot>>();
// Cache numeric Google Sheet tab IDs in memory to avoid extra metadata calls on delete.
const cachedSheetTabIds = new Map<string, number>();

export function getInitialDatabaseConfig(): DatabaseConfig {
  const envAppsScript = (import.meta.env.VITE_APPS_SCRIPT_URL || '').trim();
  const savedAppsScript =
    typeof window !== 'undefined' ? window.localStorage.getItem('ubpp_apps_script_url') || '' : '';
  const appsScriptUrl = savedAppsScript || envAppsScript;

  return {
    mode: appsScriptUrl ? 'apps_script' : 'sheets_oauth',
    spreadsheetId: DEFAULT_SPREADSHEET_ID,
    usersSheetName: USERS_SHEET_NAME,
    appsScriptUrl,
  };
}

/**
 * Escapes spreadsheet formula trigger characters on plain text fields before writing to Sheets.
 */
function sanitizeSheetCell(value: string): string {
  const str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function normalizeSpreadsheetError(status: number, bodyText: string): string {
  try {
    const parsed = JSON.parse(bodyText);
    const msg = parsed?.error?.message;
    if (status === 401) {
      return 'Your Google Sheets session has expired. Please reconnect with Google.';
    }
    if (status === 403) {
      return `Access denied to spreadsheet ${DEFAULT_SPREADSHEET_ID}. Verify that your Google account has Editor permission on this sheet.`;
    }
    if (status === 404) {
      return `Spreadsheet ${DEFAULT_SPREADSHEET_ID} or the requested sheet tab was not found.`;
    }
    if (msg) return msg;
  } catch {
    // ignore parse failure
  }
  return `Google Sheets request failed (HTTP ${status}).`;
}

async function sheetsFetch<T>(url: string, init?: RequestInit): Promise<T> {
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
    throw new Error(normalizeSpreadsheetError(response.status, text));
  }

  return text ? (JSON.parse(text) as T) : ({} as T);
}

async function appsScriptCall<T>(appsScriptUrl: string, payload: Record<string, unknown>): Promise<T> {
  const trimmed = appsScriptUrl.trim();
  if (!trimmed || !/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(trimmed)) {
    throw new Error(
      'Enter a valid deployed Google Apps Script Web App URL (https://script.google.com/macros/s/.../exec).'
    );
  }

  const controller = new AbortController();
  const timeoutId = typeof window !== 'undefined' ? window.setTimeout(() => controller.abort(), 30000) : 0;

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
      throw new Error('Apps Script directory request timed out after 30 seconds. Please retry.');
    }
    throw err;
  } finally {
    if (timeoutId) window.clearTimeout(timeoutId);
  }

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Apps Script bridge request failed (HTTP ${response.status}).`);
  }

  let parsed: { ok?: boolean; error?: string; data?: T };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Unexpected response from Apps Script Web App. Check deployment permissions.');
  }

  if (!parsed.ok) {
    throw new Error(parsed.error || 'Apps Script returned an error.');
  }

  return parsed.data as T;
}

function rowToPortalUser(row: string[], rowIndex: number): PortalUser | null {
  const userId = (row[0] || '').trim();
  const username = (row[1] || '').trim();
  if (!userId && !username) return null;

  const rawAccess = (row[4] || '').trim().toLowerCase();
  const accessLevel: AccessLevel = isValidAccessLevel(rawAccess)
    ? rawAccess
    : AccessLevel.Viewer;

  const rawStatus = (row[9] || '').trim().toLowerCase();
  const status: UserStatus = rawStatus === UserStatus.Disabled ? UserStatus.Disabled : UserStatus.Active;

  return {
    rowIndex,
    userId: userId || `USR-${rowIndex}`,
    username,
    fullName: (row[2] || '').trim() || username,
    email: (row[3] || '').trim(),
    accessLevel,
    defaultPasswordHash: (row[5] || '').trim(),
    currentPasswordHash: (row[6] || '').trim(),
    addedModules: parseModuleList(row[7]),
    removedModules: parseModuleList(row[8]),
    status,
    createdAt: (row[10] || '').trim(),
    updatedAt: (row[11] || '').trim(),
    lastLogin: (row[12] || '').trim(),
  };
}

function rowsToPortalUsers(rows: string[][]): PortalUser[] {
  const users: PortalUser[] = [];
  for (let i = 0; i < rows.length; i++) {
    const parsed = rowToPortalUser(rows[i], i + 2);
    if (parsed) {
      users.push(parsed);
    }
  }
  return users;
}

function rowsToAccessDefaultsMap(rows: string[][]): AccessLevelDefaultsMap {
  const result: AccessLevelDefaultsMap = {
    [AccessLevel.Administrator]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.Administrator]],
    [AccessLevel.SubAdministrator]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.SubAdministrator]],
    [AccessLevel.Supervisor]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.Supervisor]],
    [AccessLevel.Processor]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.Processor]],
    [AccessLevel.Viewer]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.Viewer]],
  };

  for (const row of rows) {
    const level = (row[0] || '').trim().toLowerCase();
    if (isValidAccessLevel(level)) {
      result[level] = parseModuleList(row[1]);
    }
  }

  // Ensure Administrator always retains AdminUsers module access
  if (!result[AccessLevel.Administrator].includes(ModuleKey.AdminUsers)) {
    result[AccessLevel.Administrator] = [...result[AccessLevel.Administrator], ModuleKey.AdminUsers];
  }

  return result;
}

function portalUserToRow(user: Omit<PortalUser, 'rowIndex'>): string[] {
  return [
    sanitizeSheetCell(user.userId),
    sanitizeSheetCell(user.username),
    sanitizeSheetCell(user.fullName),
    sanitizeSheetCell(user.email),
    user.accessLevel,
    user.defaultPasswordHash,
    user.currentPasswordHash,
    serializeModuleList(user.addedModules),
    serializeModuleList(user.removedModules),
    user.status,
    user.createdAt,
    user.updatedAt,
    user.lastLogin,
  ];
}

function parseAppendedRowIndex(updatedRange: string | undefined): number | null {
  if (!updatedRange) return null;
  const match = /![A-Z]+(\d+):/i.exec(updatedRange) || /![A-Z]+(\d+)$/i.exec(updatedRange);
  return match ? Number.parseInt(match[1], 10) : null;
}

export async function inspectSpreadsheet(config: DatabaseConfig): Promise<SpreadsheetInspection> {
  if (config.mode === 'apps_script') {
    return appsScriptCall<SpreadsheetInspection>(config.appsScriptUrl, {
      action: 'inspect',
      spreadsheetId: config.spreadsheetId,
      usersSheetName: config.usersSheetName,
    });
  }

  const meta = await sheetsFetch<{
    properties?: { title?: string };
    sheets?: Array<{ properties?: { title?: string; sheetId?: number } }>;
  }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}?fields=properties.title,sheets.properties(title,sheetId)`
  );

  const sheetTitles: string[] = [];
  for (const sheet of meta.sheets || []) {
    const title = sheet.properties?.title;
    const sheetId = sheet.properties?.sheetId;
    if (title) {
      sheetTitles.push(title);
      if (sheetId !== undefined) {
        cachedSheetTabIds.set(`${config.spreadsheetId}:${title}`, sheetId);
      }
    }
  }

  return {
    spreadsheetId: config.spreadsheetId,
    spreadsheetTitle: meta.properties?.title || 'Utility Bills Portal Database',
    sheetTitles,
    hasUsersSheet: sheetTitles.includes(config.usersSheetName),
    hasDefaultsSheet: sheetTitles.includes(DEFAULTS_SHEET_NAME),
  };
}

/**
 * Optimized single-round-trip directory sync:
 * - Apps Script mode: calls `syncAll` in 1 POST (gracefully falls back to parallel Promise.all on v1.0 Code.gs)
 * - Google Sheets v4 mode: fetches metadata + values:batchGet in parallel
 * - Deduplicates concurrent in-flight syncs for the same config
 */
export async function fetchFullDirectory(config: DatabaseConfig): Promise<FullDirectorySnapshot> {
  const dedupeKey = `${config.mode}|${config.spreadsheetId}|${config.usersSheetName}|${config.appsScriptUrl}`;
  const existing = inFlightSyncs.get(dedupeKey);
  if (existing) {
    return existing;
  }

  const promise = (async (): Promise<FullDirectorySnapshot> => {
    if (config.mode === 'apps_script') {
      const url = config.appsScriptUrl.trim();
      if (!legacyAppsScriptUrls.has(url)) {
        try {
          const payload = await appsScriptCall<{
            inspection: SpreadsheetInspection;
            users: string[][];
            defaults: string[][];
          }>(url, {
            action: 'syncAll',
            spreadsheetId: config.spreadsheetId,
            usersSheetName: config.usersSheetName,
          });
          return {
            inspection: payload.inspection,
            users: rowsToPortalUsers(payload.users || []),
            defaultsMap: rowsToAccessDefaultsMap(payload.defaults || []),
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (msg.includes('Unsupported action: syncAll')) {
            legacyAppsScriptUrls.add(url);
          } else {
            throw err;
          }
        }
      }

      // Parallel fallback for deployments still running Code.gs v1.0.x (3x faster than sequential)
      const [inspection, users, defaultsMap] = await Promise.all([
        inspectSpreadsheet(config),
        fetchUsers(config).catch(() => [] as PortalUser[]),
        fetchAccessDefaults(config),
      ]);
      return {
        inspection,
        users: inspection.hasUsersSheet ? users : [],
        defaultsMap,
      };
    }

    // Google Sheets API v4: inspect metadata first or in parallel with values:batchGet
    const inspection = await inspectSpreadsheet(config);
    const rangesToRead: string[] = [];
    if (inspection.hasUsersSheet) {
      rangesToRead.push(`${config.usersSheetName}!A2:M1000`);
    }
    if (inspection.hasDefaultsSheet) {
      rangesToRead.push(`${DEFAULTS_SHEET_NAME}!A2:D20`);
    }

    if (rangesToRead.length === 0) {
      return {
        inspection,
        users: [],
        defaultsMap: rowsToAccessDefaultsMap([]),
      };
    }

    const query = rangesToRead
      .map((r) => `ranges=${encodeURIComponent(r)}`)
      .join('&');
    const batch = await sheetsFetch<{
      valueRanges?: Array<{ range?: string; values?: string[][] }>;
    }>(
      `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values:batchGet?${query}`
    );

    const valueRanges = batch.valueRanges || [];
    let userRows: string[][] = [];
    let defaultRows: string[][] = [];

    let cursor = 0;
    if (inspection.hasUsersSheet) {
      userRows = valueRanges[cursor]?.values || [];
      cursor += 1;
    }
    if (inspection.hasDefaultsSheet) {
      defaultRows = valueRanges[cursor]?.values || [];
    }

    return {
      inspection,
      users: rowsToPortalUsers(userRows),
      defaultsMap: rowsToAccessDefaultsMap(defaultRows),
    };
  })();

  inFlightSyncs.set(dedupeKey, promise);
  try {
    return await promise;
  } finally {
    inFlightSyncs.delete(dedupeKey);
  }
}

export async function initializeDatabaseSheets(
  config: DatabaseConfig,
  updatedBy = 'system'
): Promise<SpreadsheetInspection> {
  if (config.mode === 'apps_script') {
    const res = await appsScriptCall<
      SpreadsheetInspection | { inspection: SpreadsheetInspection }
    >(config.appsScriptUrl, {
      action: 'initialize',
      spreadsheetId: config.spreadsheetId,
      usersSheetName: config.usersSheetName,
      updatedBy,
    });
    return 'inspection' in res ? res.inspection : res;
  }

  const inspection = await inspectSpreadsheet(config);
  const requests: Array<Record<string, unknown>> = [];

  if (!inspection.hasUsersSheet) {
    requests.push({
      addSheet: {
        properties: {
          title: config.usersSheetName,
          gridProperties: { frozenRowCount: 1 },
        },
      },
    });
  }

  if (!inspection.hasDefaultsSheet) {
    requests.push({
      addSheet: {
        properties: {
          title: DEFAULTS_SHEET_NAME,
          gridProperties: { frozenRowCount: 1 },
        },
      },
    });
  }

  if (requests.length > 0) {
    await sheetsFetch(`${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({ requests }),
    });
  }

  // Batch check existing headers in 1 call
  const headerQuery = `ranges=${encodeURIComponent(`${config.usersSheetName}!A1:M1`)}&ranges=${encodeURIComponent(`${DEFAULTS_SHEET_NAME}!A1:D10`)}`;
  const existing = await sheetsFetch<{
    valueRanges?: Array<{ values?: string[][] }>;
  }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values:batchGet?${headerQuery}`
  );

  const updates: Array<{ range: string; values: string[][] }> = [];
  const existingUserHeader = existing.valueRanges?.[0]?.values;
  if (!existingUserHeader || existingUserHeader.length === 0) {
    updates.push({
      range: `${config.usersSheetName}!A1:M1`,
      values: [[...USERS_SHEET_HEADERS]],
    });
  }

  const existingDefaults = existing.valueRanges?.[1]?.values;
  if (!existingDefaults || existingDefaults.length < 2) {
    const now = new Date().toISOString();
    const rows: string[][] = [
      [...DEFAULTS_SHEET_HEADERS],
      ...ACCESS_LEVELS.map((def) => [
        def.level,
        serializeModuleList(INITIAL_ACCESS_LEVEL_DEFAULTS[def.level]),
        now,
        updatedBy,
      ]),
    ];
    updates.push({
      range: `${DEFAULTS_SHEET_NAME}!A1:D${rows.length}`,
      values: rows,
    });
  }

  if (updates.length > 0) {
    await sheetsFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values:batchUpdate`,
      {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: updates,
        }),
      }
    );
  }

  return inspectSpreadsheet(config);
}

export async function fetchUsers(config: DatabaseConfig): Promise<PortalUser[]> {
  if (config.mode === 'apps_script') {
    const rows = await appsScriptCall<Array<string[]>>(config.appsScriptUrl, {
      action: 'readUsers',
      spreadsheetId: config.spreadsheetId,
      usersSheetName: config.usersSheetName,
    });
    return rowsToPortalUsers(rows || []);
  }

  const range = `${config.usersSheetName}!A2:M1000`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(range)}`
  );

  return rowsToPortalUsers(data.values || []);
}

export async function fetchAccessDefaults(config: DatabaseConfig): Promise<AccessLevelDefaultsMap> {
  try {
    let rows: string[][] = [];
    if (config.mode === 'apps_script') {
      rows = await appsScriptCall<string[][]>(config.appsScriptUrl, {
        action: 'readAccessDefaults',
        spreadsheetId: config.spreadsheetId,
      });
    } else {
      const data = await sheetsFetch<{ values?: string[][] }>(
        `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
          `${DEFAULTS_SHEET_NAME}!A2:D20`
        )}`
      );
      rows = data.values || [];
    }
    return rowsToAccessDefaultsMap(rows);
  } catch {
    return rowsToAccessDefaultsMap([]);
  }
}

export async function createUserInSheet(
  config: DatabaseConfig,
  user: Omit<PortalUser, 'rowIndex'>,
  fallbackNextRowIndex?: number,
  auditMeta?: AuditWriteMeta
): Promise<PortalUser> {
  const row = portalUserToRow(user);

  if (config.mode === 'apps_script') {
    const res = await appsScriptCall<{ created?: boolean; rowIndex?: number }>(
      config.appsScriptUrl,
      {
        action: 'createUser',
        spreadsheetId: config.spreadsheetId,
        usersSheetName: config.usersSheetName,
        row,
        auditMeta: buildAuditMeta({
          moduleSource: 'Admin Dashboard',
          recordKey: user.username || user.userId,
          summary: `Created user ${user.username} (${user.accessLevel})`,
          ...auditMeta,
        }),
      }
    );
    return {
      ...user,
      rowIndex: res?.rowIndex ?? fallbackNextRowIndex ?? 2,
    };
  }

  const res = await sheetsFetch<{ updates?: { updatedRange?: string } }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
      `${config.usersSheetName}!A:M`
    )}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      body: JSON.stringify({ values: [row] }),
    }
  );

  return {
    ...user,
    rowIndex: parseAppendedRowIndex(res?.updates?.updatedRange) ?? fallbackNextRowIndex ?? 2,
  };
}

export async function updateUserInSheet(
  config: DatabaseConfig,
  user: PortalUser,
  auditMeta?: AuditWriteMeta
): Promise<PortalUser> {
  const row = portalUserToRow(user);

  if (config.mode === 'apps_script') {
    const res = await appsScriptCall<{ updated?: boolean; rowIndex?: number }>(
      config.appsScriptUrl,
      {
        action: 'updateUser',
        spreadsheetId: config.spreadsheetId,
        usersSheetName: config.usersSheetName,
        rowIndex: user.rowIndex,
        userId: user.userId,
        row,
        auditMeta: buildAuditMeta({
          moduleSource: 'Admin Dashboard',
          recordKey: user.username || user.userId,
          summary: `Updated user ${user.username}`,
          ...auditMeta,
        }),
      }
    );
    return {
      ...user,
      rowIndex: res?.rowIndex ?? user.rowIndex,
    };
  }

  const range = `${config.usersSheetName}!A${user.rowIndex}:M${user.rowIndex}`;
  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
      range
    )}?valueInputOption=RAW`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [row] }),
    }
  );
  return user;
}

export async function deleteUserInSheet(
  config: DatabaseConfig,
  user: PortalUser,
  auditMeta?: AuditWriteMeta
): Promise<number> {
  if (config.mode === 'apps_script') {
    const res = await appsScriptCall<{ deleted?: boolean; rowIndex?: number }>(
      config.appsScriptUrl,
      {
        action: 'deleteUser',
        spreadsheetId: config.spreadsheetId,
        usersSheetName: config.usersSheetName,
        rowIndex: user.rowIndex,
        userId: user.userId,
        auditMeta: buildAuditMeta({
          moduleSource: 'Admin Dashboard',
          recordKey: user.username || user.userId,
          summary: `Deleted user ${user.username}`,
          ...auditMeta,
        }),
      }
    );
    return res?.rowIndex ?? user.rowIndex;
  }

  const cacheKey = `${config.spreadsheetId}:${config.usersSheetName}`;
  let sheetId = cachedSheetTabIds.get(cacheKey);
  if (sheetId === undefined) {
    await inspectSpreadsheet(config);
    sheetId = cachedSheetTabIds.get(cacheKey);
  }
  if (sheetId === undefined) {
    throw new Error(`Could not locate sheet tab "${config.usersSheetName}" for deletion.`);
  }

  await sheetsFetch(`${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId,
              dimension: 'ROWS',
              startIndex: user.rowIndex - 1,
              endIndex: user.rowIndex,
            },
          },
        },
      ],
    }),
  });

  return user.rowIndex;
}

export async function saveAccessDefaultsInSheet(
  config: DatabaseConfig,
  defaultsMap: AccessLevelDefaultsMap,
  updatedBy: string
): Promise<void> {
  const now = new Date().toISOString();
  const rows: string[][] = [
    [...DEFAULTS_SHEET_HEADERS],
    ...ACCESS_LEVELS.map((def) => [
      def.level,
      serializeModuleList(defaultsMap[def.level] || []),
      now,
      sanitizeSheetCell(updatedBy),
    ]),
  ];

  if (config.mode === 'apps_script') {
    await appsScriptCall(config.appsScriptUrl, {
      action: 'writeAccessDefaults',
      spreadsheetId: config.spreadsheetId,
      rows,
      auditMeta: buildAuditMeta({
        actorUsername: updatedBy,
        moduleSource: 'Admin Dashboard',
        recordKey: DEFAULTS_SHEET_NAME,
        summary: 'Updated Access Level Default Module Matrix',
      }),
    });
    return;
  }

  const cacheKey = `${config.spreadsheetId}:${DEFAULTS_SHEET_NAME}`;
  if (!cachedSheetTabIds.has(cacheKey)) {
    const inspection = await inspectSpreadsheet(config);
    if (!inspection.hasDefaultsSheet) {
      await sheetsFetch(`${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}:batchUpdate`, {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              addSheet: {
                properties: {
                  title: DEFAULTS_SHEET_NAME,
                  gridProperties: { frozenRowCount: 1 },
                },
              },
            },
          ],
        }),
      });
    }
  }

  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
      `${DEFAULTS_SHEET_NAME}!A1:D${rows.length}`
    )}?valueInputOption=RAW`,
    {
      method: 'PUT',
      body: JSON.stringify({ values: rows }),
    }
  );
}

export const DEFAULT_OPERATIONAL_SPREADSHEET_ID =
  '1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc';

export interface OperationalColumnProfile {
  columnLetter: string;
  header: string;
  inferredType: 'number' | 'date' | 'text' | 'mixed' | 'empty';
  nonEmptyCount: number;
  hasFormulas?: boolean;
  distinctValues?: string[];
  samples: string[];
}

export interface OperationalTabProfile {
  sheetName: string;
  found: boolean;
  gridRowCount: number;
  gridColumnCount: number;
  headerRowIndex: number;
  sampledDataRows: number;
  columns: OperationalColumnProfile[];
}

export interface OperationalSpreadsheetAnalysis {
  spreadsheetId: string;
  spreadsheetTitle: string;
  allTabs: Array<{ title: string; rowCount: number; columnCount: number }>;
  focusTabs: OperationalTabProfile[];
  sharedHeaders: string[];
  analyzedAt: string;
}

/**
 * Inspects the ENTIRE operational billing spreadsheet (all tabs) via the unified Code.gs Web App URL.
 * Automatically falls back to a second call with every discovered tab name if the deployed Code.gs
 * predates v2.2.2 whole-file inspect support.
 */
export async function inspectOperationalSpreadsheetViaAppsScript(
  appsScriptUrl: string,
  spreadsheetId: string,
  requestedTabs?: string[]
): Promise<OperationalSpreadsheetAnalysis> {
  const cleanId = spreadsheetId.trim();
  const hasExplicitTabs = Array.isArray(requestedTabs) && requestedTabs.length > 0;

  const first = await appsScriptCall<OperationalSpreadsheetAnalysis>(appsScriptUrl, {
    action: 'opsInspect',
    spreadsheetId: cleanId,
    inspectAll: !hasExplicitTabs,
    ...(hasExplicitTabs ? { tabs: requestedTabs } : {}),
  });

  if (
    !hasExplicitTabs &&
    first.allTabs &&
    first.allTabs.length > 0 &&
    first.focusTabs.length < first.allTabs.length
  ) {
    const allTabTitles = first.allTabs.map((t) => t.title).filter(Boolean);
    if (allTabTitles.length > 0) {
      return appsScriptCall<OperationalSpreadsheetAnalysis>(appsScriptUrl, {
        action: 'opsInspect',
        spreadsheetId: cleanId,
        tabs: allTabTitles,
      });
    }
  }

  return first;
}

function indexToColumnLetter(idx: number): string {
  let n = idx + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function inferColumnType(values: string[]): 'number' | 'date' | 'text' | 'mixed' | 'empty' {
  if (values.length === 0) return 'empty';
  let numCount = 0;
  let dateCount = 0;
  let textCount = 0;

  for (const raw of values) {
    const v = raw.trim();
    if (!v) continue;
    const cleanedNum = v.replace(/[₱$€,\s]/g, '').replace(/^\((.+)\)$/, '-$1');
    if (/^-?\d+(\.\d+)?%?$/.test(cleanedNum)) {
      numCount += 1;
    } else if (
      /^\d{4}[-/]\d{1,2}[-/]\d{1,2}/.test(v) ||
      /^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}/.test(v) ||
      /^[A-Za-z]{3,9}\s+\d{1,2},?\s+\d{4}$/.test(v)
    ) {
      dateCount += 1;
    } else {
      textCount += 1;
    }
  }

  const total = numCount + dateCount + textCount;
  if (total === 0) return 'empty';
  if (numCount / total >= 0.8) return 'number';
  if (dateCount / total >= 0.8) return 'date';
  if (textCount / total >= 0.8) return 'text';
  return 'mixed';
}

function detectHeaderRowIndex(rows: string[][]): number {
  const limit = Math.min(rows.length, 10);
  let bestIdx = 0;
  let bestScore = -1;

  for (let i = 0; i < limit; i++) {
    const row = rows[i] || [];
    const nonEmpty = row.map((c) => (c || '').trim()).filter(Boolean);
    if (nonEmpty.length < 2) continue;
    const alphaCells = nonEmpty.filter((c) => /[A-Za-z]/.test(c)).length;
    const score = nonEmpty.length * 2 + alphaCells;
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/**
 * Strictly read-only inspection of an ENTIRE operational billing spreadsheet (all tabs)
 * using the authenticated user's Google Sheets OAuth token. Never mutates spreadsheet data.
 */
export async function inspectOperationalSpreadsheet(
  spreadsheetId: string,
  requestedTabs?: string[]
): Promise<OperationalSpreadsheetAnalysis> {
  const cleanId = spreadsheetId.trim();
  if (!cleanId) {
    throw new Error('Enter a valid Google Spreadsheet ID to inspect.');
  }

  const meta = await sheetsFetch<{
    properties?: { title?: string };
    sheets?: Array<{
      properties?: {
        title?: string;
        gridProperties?: { rowCount?: number; columnCount?: number };
      };
    }>;
  }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(cleanId)}?fields=properties.title,sheets.properties(title,gridProperties)`
  );

  const allTabs = (meta.sheets || []).map((s) => ({
    title: s.properties?.title || 'Untitled',
    rowCount: s.properties?.gridProperties?.rowCount || 0,
    columnCount: s.properties?.gridProperties?.columnCount || 0,
  }));

  const targetList =
    Array.isArray(requestedTabs) && requestedTabs.length > 0
      ? requestedTabs
      : allTabs.map((t) => t.title);

  const resolvedTargets = targetList.map((req) => {
    const exact = allTabs.find((t) => t.title === req);
    if (exact) return { requested: req, matched: exact };
    const ci = allTabs.find((t) => t.title.toLowerCase() === req.toLowerCase());
    return { requested: req, matched: ci || null };
  });

  const existingTargets = resolvedTargets.filter((t) => t.matched !== null);
  let valueRanges: Array<{ values?: string[][] }> = [];

  if (existingTargets.length > 0) {
    const query = existingTargets
      .map((t) => {
        const title = t.matched!.title.replace(/'/g, "''");
        const isLookup = t.matched!.title.trim().toLowerCase().startsWith('lut_');
        return `ranges=${encodeURIComponent(`'${title}'!A1:AZ${isLookup ? 500 : 100}`)}`;
      })
      .join('&');

    const batch = await sheetsFetch<{
      valueRanges?: Array<{ range?: string; values?: string[][] }>;
    }>(`${SHEETS_API_BASE}/${encodeURIComponent(cleanId)}/values:batchGet?${query}`);
    valueRanges = batch.valueRanges || [];
  }

  let rangeCursor = 0;
  const focusTabs: OperationalTabProfile[] = resolvedTargets.map((target) => {
    if (!target.matched) {
      return {
        sheetName: target.requested,
        found: false,
        gridRowCount: 0,
        gridColumnCount: 0,
        headerRowIndex: 0,
        sampledDataRows: 0,
        columns: [],
      };
    }

    const rawRows = valueRanges[rangeCursor]?.values || [];
    rangeCursor += 1;

    if (rawRows.length === 0) {
      return {
        sheetName: target.matched.title,
        found: true,
        gridRowCount: target.matched.rowCount,
        gridColumnCount: target.matched.columnCount,
        headerRowIndex: 1,
        sampledDataRows: 0,
        columns: [],
      };
    }

    const headerIdx = detectHeaderRowIndex(rawRows);
    const headerRow = rawRows[headerIdx] || [];
    const dataRows = rawRows
      .slice(headerIdx + 1)
      .filter((r) => r.some((cell) => (cell || '').trim() !== ''));

    const isLookupTab = target.matched.title.trim().toLowerCase().startsWith('lut_');
    const distinctCap = isLookupTab ? 100 : 12;
    const maxCols = Math.max(
      headerRow.length,
      ...dataRows.slice(0, isLookupTab ? 200 : 50).map((r) => r.length)
    );

    const columns: OperationalColumnProfile[] = [];
    for (let col = 0; col < maxCols; col++) {
      const headerText = (headerRow[col] || '').trim();
      const colValues = dataRows
        .map((r) => (r[col] || '').trim())
        .filter(Boolean);

      if (!headerText && colValues.length === 0) continue;

      const uniqueSet = new Set(colValues);
      const distinctValues =
        uniqueSet.size > 0 && uniqueSet.size <= distinctCap
          ? Array.from(uniqueSet).slice(0, distinctCap)
          : undefined;

      columns.push({
        columnLetter: indexToColumnLetter(col),
        header: headerText || `(Unnamed Column ${indexToColumnLetter(col)})`,
        inferredType: inferColumnType(colValues),
        nonEmptyCount: colValues.length,
        distinctValues,
        samples: colValues.slice(0, isLookupTab ? 10 : 3),
      });
    }

    return {
      sheetName: target.matched.title,
      found: true,
      gridRowCount: target.matched.rowCount,
      gridColumnCount: target.matched.columnCount,
      headerRowIndex: headerIdx + 1,
      sampledDataRows: dataRows.length,
      columns,
    };
  });

  // Compute headers shared across 2+ inspected tabs (helpful for joining For_Process <-> SOA)
  const headerFrequency = new Map<string, { label: string; count: number }>();
  for (const tab of focusTabs) {
    const seenInTab = new Set<string>();
    for (const col of tab.columns) {
      const norm = col.header.trim().toLowerCase();
      if (!norm || norm.startsWith('(unnamed') || seenInTab.has(norm)) continue;
      seenInTab.add(norm);
      const existing = headerFrequency.get(norm);
      if (existing) {
        existing.count += 1;
      } else {
        headerFrequency.set(norm, { label: col.header, count: 1 });
      }
    }
  }

  const sharedHeaders = Array.from(headerFrequency.values())
    .filter((entry) => entry.count >= 2)
    .map((entry) => entry.label);

  return {
    spreadsheetId: cleanId,
    spreadsheetTitle: meta.properties?.title || 'Operational Billing Spreadsheet',
    allTabs,
    focusTabs,
    sharedHeaders,
    analyzedAt: new Date().toISOString(),
  };
}
