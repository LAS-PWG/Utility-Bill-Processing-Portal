import {
  AuditActorContext,
  AuditFieldDiff,
  AuditLogEntry,
  AuditPruneResult,
  AuditReadFilters,
  AuditReadResult,
  AuditRevertResult,
  AuditWriteMeta,
  DEFAULT_AUDIT_LOG_SPREADSHEET_ID,
} from '../types/audit';
import { DatabaseConfig } from './sheetsDatabase';

let activeActorContext: AuditActorContext = {
  actorUsername: 'portal_user',
  actorRole: '',
  moduleSource: 'Portal',
};

export function setAuditActorContext(context: Partial<AuditActorContext>): void {
  activeActorContext = {
    actorUsername: context.actorUsername ?? activeActorContext.actorUsername,
    actorRole: context.actorRole ?? activeActorContext.actorRole,
    moduleSource: context.moduleSource ?? activeActorContext.moduleSource,
  };
}

export function getAuditActorContext(): AuditActorContext {
  return { ...activeActorContext };
}

export function buildAuditMeta(overrides?: AuditWriteMeta): AuditWriteMeta {
  return {
    actorUsername: overrides?.actorUsername || activeActorContext.actorUsername || 'portal_user',
    actorRole: overrides?.actorRole || activeActorContext.actorRole || '',
    moduleSource: overrides?.moduleSource || activeActorContext.moduleSource || 'Portal',
    ...(overrides?.actionType ? { actionType: overrides.actionType } : {}),
    ...(overrides?.recordKey ? { recordKey: overrides.recordKey } : {}),
    ...(overrides?.batchId ? { batchId: overrides.batchId } : {}),
    ...(overrides?.summary ? { summary: overrides.summary } : {}),
    ...(overrides?.skipAudit ? { skipAudit: true } : {}),
  };
}

async function auditAppsScriptPost<T>(
  appsScriptUrl: string,
  payload: Record<string, unknown>
): Promise<T> {
  const trimmed = appsScriptUrl.trim();
  if (!trimmed || !/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(trimmed)) {
    throw new Error(
      'A deployed Google Apps Script Web App URL (Code.gs v2.4.0+) is required for the Site-Wide Change Log.'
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
      throw new Error('Change Log request timed out after 30 seconds. Please retry.');
    }
    throw err;
  } finally {
    if (timeoutId) window.clearTimeout(timeoutId);
  }

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Change Log request failed (HTTP ${response.status}).`);
  }

  let parsed: { ok?: boolean; error?: string; data?: T };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Unexpected response from Apps Script Web App while accessing Audit_Change_Log.');
  }

  if (!parsed.ok) {
    const errMsg = parsed.error || 'Apps Script returned a Change Log error.';
    if (errMsg.includes('Unsupported action: audit')) {
      throw new Error(
        'Your deployed Code.gs does not yet support Audit_Change_Log. Republish Code.gs v2.4.0 (Manage deployments -> New version) to enable the Change Log.'
      );
    }
    throw new Error(errMsg);
  }

  return parsed.data as T;
}

export async function fetchChangeLogs(
  dbConfig: DatabaseConfig,
  options?: {
    days?: number;
    limit?: number;
    filters?: AuditReadFilters;
    spreadsheetId?: string;
  }
): Promise<AuditReadResult> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error(
      'Site-Wide Change Log requires Apps Script Bridge mode (Code.gs v2.4.0).'
    );
  }

  return auditAppsScriptPost<AuditReadResult>(dbConfig.appsScriptUrl, {
    action: 'auditReadLogs',
    spreadsheetId: options?.spreadsheetId || DEFAULT_AUDIT_LOG_SPREADSHEET_ID,
    days: options?.days ?? 7,
    limit: options?.limit ?? 800,
    filters: options?.filters || {},
  });
}

export async function revertChangeLogEntry(
  dbConfig: DatabaseConfig,
  params: {
    logId: string;
    actorUsername: string;
    actorRole: string;
    reason?: string;
    forceConflict?: boolean;
    spreadsheetId?: string;
  }
): Promise<AuditRevertResult> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Reverting changes requires Apps Script Bridge mode (Code.gs v2.4.0).');
  }

  return auditAppsScriptPost<AuditRevertResult>(dbConfig.appsScriptUrl, {
    action: 'auditRevertLog',
    spreadsheetId: params.spreadsheetId || DEFAULT_AUDIT_LOG_SPREADSHEET_ID,
    logId: params.logId,
    actorUsername: params.actorUsername,
    actorRole: params.actorRole,
    reason: params.reason || '',
    forceConflict: Boolean(params.forceConflict),
  });
}

export interface PruneAuditLogsOptions {
  mode?: 'retention' | 'date_range' | 'all';
  retentionDays?: number;
  fromDate?: string;
  toDate?: string;
  confirmPhrase?: string;
  actorRole?: string;
  spreadsheetId?: string;
}

export async function pruneChangeLogsNow(
  dbConfig: DatabaseConfig,
  retentionDaysOrOpts: number | PruneAuditLogsOptions = 14,
  spreadsheetId = DEFAULT_AUDIT_LOG_SPREADSHEET_ID
): Promise<AuditPruneResult> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Pruning Change Logs requires Apps Script Bridge mode (Code.gs v2.9.3).');
  }

  const opts: PruneAuditLogsOptions =
    typeof retentionDaysOrOpts === 'number'
      ? { mode: 'retention', retentionDays: retentionDaysOrOpts, spreadsheetId }
      : { spreadsheetId, ...retentionDaysOrOpts };

  return auditAppsScriptPost<AuditPruneResult>(dbConfig.appsScriptUrl, {
    action: 'auditPruneLogs',
    spreadsheetId: opts.spreadsheetId || spreadsheetId,
    mode: opts.mode || 'retention',
    retentionDays: opts.retentionDays ?? 14,
    fromDate: opts.fromDate || '',
    toDate: opts.toDate || '',
    confirmPhrase: opts.confirmPhrase || '',
    actorRole: opts.actorRole || '',
  });
}

export function safeParseAuditSnapshot(rawJson: string | undefined): Record<string, unknown> | null {
  const trimmed = (rawJson || '').trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { value: parsed };
  } catch {
    return null;
  }
}

export function computeAuditRowDiff(
  beforeJson: string | undefined,
  afterJson: string | undefined
): AuditFieldDiff[] {
  const beforeObj = safeParseAuditSnapshot(beforeJson) || {};
  const afterObj = safeParseAuditSnapshot(afterJson) || {};

  const keySet = new Set<string>([...Object.keys(beforeObj), ...Object.keys(afterObj)]);
  const diffs: AuditFieldDiff[] = [];

  for (const field of keySet) {
    const rawBefore = beforeObj[field];
    const rawAfter = afterObj[field];
    const beforeValue =
      rawBefore === undefined || rawBefore === null
        ? ''
        : typeof rawBefore === 'object'
        ? JSON.stringify(rawBefore)
        : String(rawBefore);
    const afterValue =
      rawAfter === undefined || rawAfter === null
        ? ''
        : typeof rawAfter === 'object'
        ? JSON.stringify(rawAfter)
        : String(rawAfter);

    diffs.push({
      field,
      beforeValue,
      afterValue,
      changed: beforeValue.trim() !== afterValue.trim(),
    });
  }

  return diffs;
}

export function exportAuditLogsToCsv(entries: AuditLogEntry[]): string {
  const headers = [
    'Log ID',
    'Timestamp',
    'Actor',
    'Role',
    'Database',
    'Sheet',
    'Module',
    'Action',
    'Record Key',
    'Row #',
    'Batch ID',
    'Summary',
    'Status',
  ];

  const escapeCsv = (val: string | number) => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const lines = [headers.map(escapeCsv).join(',')];
  for (const e of entries) {
    lines.push(
      [
        e.logId,
        e.timestamp,
        e.actorUsername,
        e.actorRole,
        e.dbScope,
        e.sheetName,
        e.moduleSource,
        e.actionType,
        e.recordKey,
        e.targetRowIndex,
        e.batchId,
        e.summary,
        e.revertStatus,
      ]
        .map(escapeCsv)
        .join(',')
    );
  }
  return lines.join('\r\n');
}
