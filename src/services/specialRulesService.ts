import {
  SPECIAL_RULES_HEADERS,
  SPECIAL_RULES_SHEET_NAME,
  SpecialRuleRecord,
  SpecialRuleType,
} from '../types/specialRules';
import {
  mergeSpecialRulesWithDefaults,
  normalizeSpecialRuleType,
} from '../utils/specialRulesEngine';
import {
  DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  DatabaseConfig,
} from './sheetsDatabase';
import {
  invalidateBillingSnapshotCache,
  invalidateLookupSessionCache,
} from './billingService';

interface RawSpecialRulesTab {
  sheetName?: string;
  missing?: boolean;
  headerRowIndex?: number;
  headers?: string[];
  rows?: Array<{ rowIndex: number; values: string[] }>;
}

function buildHeaderIndex(headers: string[] | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (!Array.isArray(headers)) return map;
  headers.forEach((h, idx) => {
    const norm = String(h || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (norm && !map.has(norm)) map.set(norm, idx);
  });
  return map;
}

function readCell(
  values: string[],
  headerMap: Map<string, number>,
  aliases: string[]
): string {
  for (const alias of aliases) {
    const norm = alias
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    const idx = headerMap.get(norm);
    if (idx !== undefined) {
      return String(values[idx] ?? '').trim();
    }
  }
  return '';
}

function parseBoolCell(raw: string): boolean {
  const norm = raw.trim().toLowerCase();
  if (!norm) return true;
  return norm === 'true' || norm === 'yes' || norm === '1' || norm === 'active' || norm === 'enabled';
}

export function parseSpecialRulesFromRawTab(
  tab: RawSpecialRulesTab | undefined | null
): SpecialRuleRecord[] {
  if (!tab || tab.missing || !Array.isArray(tab.rows) || tab.rows.length === 0) {
    return mergeSpecialRulesWithDefaults([]);
  }
  const hMap = buildHeaderIndex(tab.headers);
  const parsed: SpecialRuleRecord[] = [];

  for (const row of tab.rows) {
    const vals = Array.isArray(row.values) ? row.values : [];
    const ruleId = readCell(vals, hMap, ['Rule ID', 'RuleID', 'ID']);
    const ruleName = readCell(vals, hMap, ['Rule Name', 'RuleName', 'Name']);
    const targetBiller = readCell(vals, hMap, ['Target Biller', 'TargetBiller', 'Biller', 'Payee']);
    if (!ruleId && !ruleName && !targetBiller) continue;

    const ruleType = normalizeSpecialRuleType(
      readCell(vals, hMap, ['Rule Type', 'RuleType', 'Type'])
    );
    const scope = readCell(vals, hMap, ['Scope', 'Applies To']);
    const enabledRaw = readCell(vals, hMap, ['Enabled', 'Active', 'Status']);
    const priorityRaw = Number(readCell(vals, hMap, ['Priority']));
    const configJson = readCell(vals, hMap, ['Config JSON', 'ConfigJSON', 'Config']);
    const notes = readCell(vals, hMap, ['Notes', 'Remarks', 'Description']);
    const updatedBy = readCell(vals, hMap, ['Updated By', 'UpdatedBy']);
    const updatedAt = readCell(vals, hMap, ['Updated At', 'UpdatedAt']);

    parsed.push({
      rowIndex: row.rowIndex,
      ruleId: ruleId || `RULE-${row.rowIndex}`,
      ruleName: ruleName || `${targetBiller || 'Biller'} Rule`,
      ruleType,
      targetBiller,
      scope:
        scope ||
        (ruleType === 'RFP_PRINT_USE_ALT_ACCOUNT'
          ? 'All RFP Print Files (Cover Slip, Summary, 12-Month Ledger, Attached SOA Labels)'
          : 'Admin & Operations Reference'),
      enabled: parseBoolCell(enabledRaw),
      priority: Number.isFinite(priorityRaw) && priorityRaw > 0 ? priorityRaw : 50,
      configJson: configJson || '{}',
      notes,
      updatedBy,
      updatedAt,
      isPersisted: true,
    });
  }

  return mergeSpecialRulesWithDefaults(parsed);
}

async function callSpecialRulesBridge<T = unknown>(
  dbConfig: DatabaseConfig,
  payload: Record<string, unknown>,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<T> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Special Rules management requires Apps Script Bridge mode.');
  }
  const response = await fetch(dbConfig.appsScriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      spreadsheetId,
      ...payload,
    }),
  });
  const text = await response.text();
  let parsed: { ok?: boolean; error?: string; data?: T } | null = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Invalid response from Apps Script (${response.status}): ${text.slice(0, 160)}`);
  }
  if (!response.ok || !parsed?.ok) {
    throw new Error(parsed?.error || `Apps Script call failed (${response.status}).`);
  }
  return parsed.data as T;
}

export async function fetchSpecialRules(
  dbConfig: DatabaseConfig,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<{ rules: SpecialRuleRecord[]; sheetExists: boolean }> {
  try {
    const tab = await callSpecialRulesBridge<RawSpecialRulesTab>(
      dbConfig,
      {
        action: 'opsReadSheet',
        sheetName: SPECIAL_RULES_SHEET_NAME,
        includeLinks: false,
      },
      spreadsheetId
    );
    return {
      rules: parseSpecialRulesFromRawTab(tab),
      sheetExists: Boolean(tab && !tab.missing),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/not found|missing|does not exist/i.test(msg)) {
      return {
        rules: mergeSpecialRulesWithDefaults([]),
        sheetExists: false,
      };
    }
    throw err;
  }
}

export interface SaveSpecialRuleInput {
  rowIndex?: number;
  isPersisted?: boolean;
  ruleId?: string;
  ruleName: string;
  ruleType: SpecialRuleType;
  targetBiller: string;
  scope: string;
  enabled: boolean;
  priority?: number;
  configJson?: string;
  notes?: string;
}

export function generateSpecialRuleId(targetBiller: string): string {
  const slug = targetBiller
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 6);
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `RULE-${slug || 'CUSTOM'}-${rand}`;
}

export async function saveSpecialRule(
  dbConfig: DatabaseConfig,
  input: SaveSpecialRuleInput,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<SpecialRuleRecord> {
  const nowIso = new Date().toISOString();
  const ruleId = (input.ruleId || '').trim() || generateSpecialRuleId(input.targetBiller);
  const priority =
    typeof input.priority === 'number' && Number.isFinite(input.priority) && input.priority > 0
      ? Math.round(input.priority)
      : 50;

  const recordPayload: Record<string, string> = {
    'Rule ID': ruleId,
    'Rule Name': input.ruleName.trim(),
    'Rule Type': input.ruleType,
    'Target Biller': input.targetBiller.trim(),
    Scope: input.scope.trim(),
    Enabled: input.enabled ? 'TRUE' : 'FALSE',
    Priority: String(priority),
    'Config JSON': (input.configJson || '{}').trim() || '{}',
    Notes: (input.notes || '').trim(),
    'Updated By': actorUsername,
    'Updated At': nowIso,
  };

  let savedRowIndex = input.rowIndex || 0;

  if (input.isPersisted && savedRowIndex >= 2) {
    const res = await callSpecialRulesBridge<{ rowIndex: number }>(
      dbConfig,
      {
        action: 'opsUpdateRow',
        sheetName: SPECIAL_RULES_SHEET_NAME,
        rowIndex: savedRowIndex,
        record: recordPayload,
        headers: [...SPECIAL_RULES_HEADERS],
        expectedKeyColumn: 'Rule ID',
        expectedKeyValue: ruleId,
        auditMeta: {
          actorUsername,
          moduleSource: 'Admin · Special Rules',
          recordKey: ruleId,
          summary: `Updated special rule ${ruleId} (${input.ruleName.trim()}) [${
            input.enabled ? 'Enabled' : 'Disabled'
          }]`,
        },
      },
      spreadsheetId
    );
    savedRowIndex = res?.rowIndex || savedRowIndex;
  } else {
    const res = await callSpecialRulesBridge<{ rowIndex: number }>(
      dbConfig,
      {
        action: 'opsAppendRow',
        sheetName: SPECIAL_RULES_SHEET_NAME,
        record: recordPayload,
        headers: [...SPECIAL_RULES_HEADERS],
        createIfMissing: true,
        auditMeta: {
          actorUsername,
          moduleSource: 'Admin · Special Rules',
          recordKey: ruleId,
          summary: `Saved special rule ${ruleId} (${input.ruleName.trim()}) [${
            input.enabled ? 'Enabled' : 'Disabled'
          }]`,
        },
      },
      spreadsheetId
    );
    savedRowIndex = res?.rowIndex || 2;
  }

  invalidateLookupSessionCache();
  invalidateBillingSnapshotCache();

  return {
    rowIndex: savedRowIndex,
    ruleId,
    ruleName: input.ruleName.trim(),
    ruleType: input.ruleType,
    targetBiller: input.targetBiller.trim(),
    scope: input.scope.trim(),
    enabled: input.enabled,
    priority,
    configJson: (input.configJson || '{}').trim() || '{}',
    notes: (input.notes || '').trim(),
    updatedBy: actorUsername,
    updatedAt: nowIso,
    isPersisted: true,
  };
}

export async function deleteSpecialRule(
  dbConfig: DatabaseConfig,
  rule: SpecialRuleRecord,
  actorUsername: string,
  spreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID
): Promise<void> {
  if (!rule.isPersisted || rule.rowIndex < 2) {
    throw new Error('Built-in default rules cannot be deleted directly — disable them instead.');
  }
  await callSpecialRulesBridge(
    dbConfig,
    {
      action: 'opsDeleteRow',
      sheetName: SPECIAL_RULES_SHEET_NAME,
      rowIndex: rule.rowIndex,
      auditMeta: {
        actorUsername,
        moduleSource: 'Admin · Special Rules',
        recordKey: rule.ruleId,
        summary: `Deleted special rule ${rule.ruleId} (${rule.ruleName})`,
      },
    },
    spreadsheetId
  );

  invalidateLookupSessionCache();
  invalidateBillingSnapshotCache();
}
