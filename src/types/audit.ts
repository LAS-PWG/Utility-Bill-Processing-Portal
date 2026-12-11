export const DEFAULT_AUDIT_LOG_SPREADSHEET_ID =
  '1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY';

export const AUDIT_LOG_SHEET_NAME = 'Audit_Change_Log';

export type AuditActionType =
  | 'CREATE'
  | 'BATCH_CREATE'
  | 'UPDATE'
  | 'CANCEL'
  | 'DELETE'
  | 'REVERT';

export type AuditDbScope = 'billing_db' | 'user_db';

export type AuditRevertStatus = 'active' | 'reverted' | 'n/a';

export interface AuditActorContext {
  actorUsername: string;
  actorRole: string;
  moduleSource: string;
}

export interface AuditWriteMeta {
  actorUsername?: string;
  actorRole?: string;
  moduleSource?: string;
  actionType?: AuditActionType;
  recordKey?: string;
  batchId?: string;
  summary?: string;
  skipAudit?: boolean;
}

export interface AuditLogEntry {
  logRowIndex: number;
  logId: string;
  timestamp: string;
  actorUsername: string;
  actorRole: string;
  dbScope: AuditDbScope | string;
  sheetName: string;
  moduleSource: string;
  actionType: AuditActionType | string;
  recordKey: string;
  targetRowIndex: number;
  batchId: string;
  summary: string;
  beforeJson: string;
  afterJson: string;
  revertStatus: AuditRevertStatus | string;
}

export interface AuditReadFilters {
  actor?: string;
  sheetName?: string;
  actionType?: string;
  revertStatus?: string;
}

export interface AuditReadResult {
  spreadsheetId: string;
  sheetName: string;
  retentionDays: number;
  totalInWindow: number;
  entries: AuditLogEntry[];
}

export interface AuditRevertResult {
  reverted: boolean;
  conflict: boolean;
  message?: string;
  revertedLogId?: string;
  revertEntryId?: string;
  detail?: string;
  currentRow?: Record<string, unknown> | null;
  expectedAfter?: Record<string, unknown> | null;
}

export interface AuditPruneResult {
  prunedCount: number;
  remainingCount: number;
  retentionDays: number;
  prunedAt?: string;
}

export interface AuditFieldDiff {
  field: string;
  beforeValue: string;
  afterValue: string;
  changed: boolean;
}
