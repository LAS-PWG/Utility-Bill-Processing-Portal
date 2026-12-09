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
import { getAccessToken } from './googleAuth';

const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

export interface DatabaseConfig {
  mode: ConnectionMode;
  spreadsheetId: string;
  usersSheetName: string;
  appsScriptUrl: string;
}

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

  const response = await fetch(trimmed, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });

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

  const sheetTitles = (meta.sheets || [])
    .map((s) => s.properties?.title || '')
    .filter(Boolean);

  return {
    spreadsheetId: config.spreadsheetId,
    spreadsheetTitle: meta.properties?.title || 'Utility Bills Portal Database',
    sheetTitles,
    hasUsersSheet: sheetTitles.includes(config.usersSheetName),
    hasDefaultsSheet: sheetTitles.includes(DEFAULTS_SHEET_NAME),
  };
}

export async function initializeDatabaseSheets(
  config: DatabaseConfig,
  updatedBy = 'system'
): Promise<SpreadsheetInspection> {
  if (config.mode === 'apps_script') {
    return appsScriptCall<SpreadsheetInspection>(config.appsScriptUrl, {
      action: 'initialize',
      spreadsheetId: config.spreadsheetId,
      usersSheetName: config.usersSheetName,
      updatedBy,
    });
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

  // Ensure Users header row exists if row 1 is empty
  const existingUserHeader = await sheetsFetch<{ values?: string[][] }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
      `${config.usersSheetName}!A1:M1`
    )}`
  );

  if (!existingUserHeader.values || existingUserHeader.values.length === 0) {
    await sheetsFetch(
      `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
        `${config.usersSheetName}!A1:M1`
      )}?valueInputOption=RAW`,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [[...USERS_SHEET_HEADERS]] }),
      }
    );
  }

  // Ensure AccessLevelDefaults header + default rows exist if empty
  const existingDefaults = await sheetsFetch<{ values?: string[][] }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
      `${DEFAULTS_SHEET_NAME}!A1:D10`
    )}`
  );

  if (!existingDefaults.values || existingDefaults.values.length < 2) {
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

  return inspectSpreadsheet(config);
}

export async function fetchUsers(config: DatabaseConfig): Promise<PortalUser[]> {
  if (config.mode === 'apps_script') {
    const rows = await appsScriptCall<Array<string[]>>(config.appsScriptUrl, {
      action: 'readUsers',
      spreadsheetId: config.spreadsheetId,
      usersSheetName: config.usersSheetName,
    });
    return rows
      .map((row, idx) => rowToPortalUser(row, idx + 2))
      .filter((u): u is PortalUser => u !== null);
  }

  const range = `${config.usersSheetName}!A2:M1000`;
  const data = await sheetsFetch<{ values?: string[][] }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(range)}`
  );

  const rows = data.values || [];
  const users: PortalUser[] = [];

  for (let i = 0; i < rows.length; i++) {
    const parsed = rowToPortalUser(rows[i], i + 2);
    if (parsed) {
      users.push(parsed);
    }
  }

  return users;
}

export async function fetchAccessDefaults(config: DatabaseConfig): Promise<AccessLevelDefaultsMap> {
  const result: AccessLevelDefaultsMap = {
    [AccessLevel.Administrator]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.Administrator]],
    [AccessLevel.SubAdministrator]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.SubAdministrator]],
    [AccessLevel.Supervisor]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.Supervisor]],
    [AccessLevel.Processor]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.Processor]],
    [AccessLevel.Viewer]: [...INITIAL_ACCESS_LEVEL_DEFAULTS[AccessLevel.Viewer]],
  };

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

    for (const row of rows) {
      const level = (row[0] || '').trim().toLowerCase();
      if (isValidAccessLevel(level)) {
        result[level] = parseModuleList(row[1]);
      }
    }
  } catch {
    // Fallback to initial defaults if AccessLevelDefaults tab has not been created yet
  }

  // Ensure Administrator always retains AdminUsers module access
  if (!result[AccessLevel.Administrator].includes(ModuleKey.AdminUsers)) {
    result[AccessLevel.Administrator] = [...result[AccessLevel.Administrator], ModuleKey.AdminUsers];
  }

  return result;
}

export async function createUserInSheet(
  config: DatabaseConfig,
  user: Omit<PortalUser, 'rowIndex'>
): Promise<void> {
  const row = portalUserToRow(user);

  if (config.mode === 'apps_script') {
    await appsScriptCall(config.appsScriptUrl, {
      action: 'createUser',
      spreadsheetId: config.spreadsheetId,
      usersSheetName: config.usersSheetName,
      row,
    });
    return;
  }

  await sheetsFetch(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}/values/${encodeURIComponent(
      `${config.usersSheetName}!A:M`
    )}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    {
      method: 'POST',
      body: JSON.stringify({ values: [row] }),
    }
  );
}

export async function updateUserInSheet(
  config: DatabaseConfig,
  user: PortalUser
): Promise<void> {
  const row = portalUserToRow(user);

  if (config.mode === 'apps_script') {
    await appsScriptCall(config.appsScriptUrl, {
      action: 'updateUser',
      spreadsheetId: config.spreadsheetId,
      usersSheetName: config.usersSheetName,
      rowIndex: user.rowIndex,
      userId: user.userId,
      row,
    });
    return;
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
}

export async function deleteUserInSheet(
  config: DatabaseConfig,
  user: PortalUser
): Promise<void> {
  if (config.mode === 'apps_script') {
    await appsScriptCall(config.appsScriptUrl, {
      action: 'deleteUser',
      spreadsheetId: config.spreadsheetId,
      usersSheetName: config.usersSheetName,
      rowIndex: user.rowIndex,
      userId: user.userId,
    });
    return;
  }

  // Fetch numeric sheetId for Users tab before issuing deleteDimension
  const meta = await sheetsFetch<{
    sheets?: Array<{ properties?: { title?: string; sheetId?: number } }>;
  }>(
    `${SHEETS_API_BASE}/${encodeURIComponent(config.spreadsheetId)}?fields=sheets.properties(title,sheetId)`
  );

  const targetSheet = (meta.sheets || []).find(
    (s) => s.properties?.title === config.usersSheetName
  );
  const sheetId = targetSheet?.properties?.sheetId;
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
    });
    return;
  }

  // Ensure AccessLevelDefaults tab exists before writing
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
