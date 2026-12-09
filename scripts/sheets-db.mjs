#!/usr/bin/env node
/**
 * Utility Bills Processing Portal — Google Sheets Read/Write CLI Script
 *
 * Reads and writes the Users and AccessLevelDefaults sheets in spreadsheet
 * 1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY using Google Sheets API v4.
 *
 * Required Environment Variable:
 *   GOOGLE_SHEETS_ACCESS_TOKEN  (OAuth 2.0 Bearer token with spreadsheets scope)
 * Optional Environment Variables:
 *   VITE_SPREADSHEET_ID         (default: 1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY)
 *   VITE_USERS_SHEET_NAME       (default: Users)
 *
 * Commands:
 *   node scripts/sheets-db.mjs inspect
 *   node scripts/sheets-db.mjs init
 *   node scripts/sheets-db.mjs read-users
 *   node scripts/sheets-db.mjs create-user <username> <fullName> <email> <accessLevel> <defaultPassword>
 *   node scripts/sheets-db.mjs read-defaults
 */

import { hashPasswordSync } from './hash-password.mjs';

const SPREADSHEET_ID =
  process.env.VITE_SPREADSHEET_ID || '1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY';
const USERS_SHEET = process.env.VITE_USERS_SHEET_NAME || 'Users';
const DEFAULTS_SHEET = 'AccessLevelDefaults';
const API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';

const USERS_HEADERS = [
  'user_id',
  'username',
  'full_name',
  'email',
  'access_level',
  'default_password_hash',
  'current_password_hash',
  'added_modules',
  'removed_modules',
  'status',
  'created_at',
  'updated_at',
  'last_login',
];

const DEFAULTS_HEADERS = ['access_level', 'default_modules', 'updated_at', 'updated_by'];

const INITIAL_DEFAULTS = [
  [
    'administrator',
    'bills_intake,meter_validation,tariff_computation,invoice_approval,payment_batching,account_ledger,audit_reports,admin_users',
  ],
  [
    'sub_administrator',
    'bills_intake,meter_validation,tariff_computation,invoice_approval,account_ledger,audit_reports,admin_users',
  ],
  [
    'supervisor',
    'bills_intake,meter_validation,tariff_computation,invoice_approval,payment_batching,account_ledger,audit_reports',
  ],
  ['processor', 'bills_intake,meter_validation,tariff_computation,account_ledger'],
  ['viewer', 'account_ledger,audit_reports'],
];

function getToken() {
  const token = process.env.GOOGLE_SHEETS_ACCESS_TOKEN;
  if (!token) {
    throw new Error('Set GOOGLE_SHEETS_ACCESS_TOKEN in your environment before running this script.');
  }
  return token;
}

function sanitizeCell(value) {
  const str = String(value ?? '');
  return /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
}

async function sheetsRequest(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${getToken()}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Google Sheets API error (HTTP ${res.status}): ${text}`);
  }
  return text ? JSON.parse(text) : {};
}

async function inspect() {
  const meta = await sheetsRequest(
    `${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}?fields=properties.title,sheets.properties(title,sheetId)`
  );
  const titles = (meta.sheets || []).map((s) => s.properties?.title).filter(Boolean);
  return {
    spreadsheetId: SPREADSHEET_ID,
    title: meta.properties?.title,
    sheetTitles: titles,
    hasUsersSheet: titles.includes(USERS_SHEET),
    hasDefaultsSheet: titles.includes(DEFAULTS_SHEET),
  };
}

async function initSheets() {
  const meta = await inspect();
  const requests = [];
  if (!meta.hasUsersSheet) {
    requests.push({ addSheet: { properties: { title: USERS_SHEET, gridProperties: { frozenRowCount: 1 } } } });
  }
  if (!meta.hasDefaultsSheet) {
    requests.push({ addSheet: { properties: { title: DEFAULTS_SHEET, gridProperties: { frozenRowCount: 1 } } } });
  }
  if (requests.length > 0) {
    await sheetsRequest(`${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}:batchUpdate`, {
      method: 'POST',
      body: JSON.stringify({ requests }),
    });
  }

  const headerCheck = await sheetsRequest(
    `${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}/values/${encodeURIComponent(`${USERS_SHEET}!A1:M1`)}`
  );
  if (!headerCheck.values || headerCheck.values.length === 0) {
    await sheetsRequest(
      `${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}/values/${encodeURIComponent(
        `${USERS_SHEET}!A1:M1`
      )}?valueInputOption=RAW`,
      { method: 'PUT', body: JSON.stringify({ values: [USERS_HEADERS] }) }
    );
  }

  const defaultsCheck = await sheetsRequest(
    `${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}/values/${encodeURIComponent(`${DEFAULTS_SHEET}!A1:D10`)}`
  );
  if (!defaultsCheck.values || defaultsCheck.values.length < 2) {
    const now = new Date().toISOString();
    const rows = [
      DEFAULTS_HEADERS,
      ...INITIAL_DEFAULTS.map(([lvl, mods]) => [lvl, mods, now, 'cli_init']),
    ];
    await sheetsRequest(
      `${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}/values/${encodeURIComponent(
        `${DEFAULTS_SHEET}!A1:D${rows.length}`
      )}?valueInputOption=RAW`,
      { method: 'PUT', body: JSON.stringify({ values: rows }) }
    );
  }

  return inspect();
}

async function readUsers() {
  const data = await sheetsRequest(
    `${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}/values/${encodeURIComponent(`${USERS_SHEET}!A2:M1000`)}`
  );
  return (data.values || []).map((row, idx) => ({
    rowIndex: idx + 2,
    userId: row[0] || '',
    username: row[1] || '',
    fullName: row[2] || '',
    email: row[3] || '',
    accessLevel: row[4] || '',
    hasDefaultPasswordHash: Boolean(row[5]),
    hasCurrentPasswordHash: Boolean(row[6]),
    addedModules: row[7] || '',
    removedModules: row[8] || '',
    status: row[9] || 'active',
  }));
}

async function createUser(username, fullName, email, accessLevel, defaultPassword) {
  const existing = await readUsers();
  const nextId = `USR-${String(existing.length + 1).padStart(4, '0')}`;
  const now = new Date().toISOString();
  const defaultHash = hashPasswordSync(defaultPassword);

  const row = [
    sanitizeCell(nextId),
    sanitizeCell(username),
    sanitizeCell(fullName),
    sanitizeCell(email),
    accessLevel,
    defaultHash,
    '', // current_password_hash left empty to force password change on first login
    '',
    '',
    'active',
    now,
    now,
    '',
  ];

  await sheetsRequest(
    `${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}/values/${encodeURIComponent(
      `${USERS_SHEET}!A:M`
    )}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    { method: 'POST', body: JSON.stringify({ values: [row] }) }
  );

  return { userId: nextId, username, accessLevel };
}

async function readDefaults() {
  const data = await sheetsRequest(
    `${API_BASE}/${encodeURIComponent(SPREADSHEET_ID)}/values/${encodeURIComponent(`${DEFAULTS_SHEET}!A2:D20`)}`
  );
  return data.values || [];
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case 'inspect':
      console.log(JSON.stringify(await inspect(), null, 2));
      break;
    case 'init':
      console.log(JSON.stringify(await initSheets(), null, 2));
      break;
    case 'read-users':
      console.log(JSON.stringify(await readUsers(), null, 2));
      break;
    case 'create-user': {
      const [username, fullName, email, accessLevel, defaultPassword] = args;
      if (!username || !fullName || !accessLevel || !defaultPassword) {
        throw new Error(
          'Usage: node scripts/sheets-db.mjs create-user <username> <fullName> <email> <accessLevel> <defaultPassword>'
        );
      }
      console.log(
        JSON.stringify(await createUser(username, fullName, email || '', accessLevel, defaultPassword), null, 2)
      );
      break;
    }
    case 'read-defaults':
      console.log(JSON.stringify(await readDefaults(), null, 2));
      break;
    default:
      console.error('Commands: inspect | init | read-users | create-user | read-defaults');
      process.exit(1);
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
