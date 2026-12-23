import { DEFAULT_OPERATIONAL_SPREADSHEET_ID, DatabaseConfig } from './sheetsDatabase';

export type SoftLockScope = 'for_process' | 'rfp_soa';
export type SoftLockMode = 'editing' | 'selected' | 'printing';

export interface SoftLockRecord {
  key: string;
  scope: SoftLockScope | string;
  label: string;
  mode: SoftLockMode | string;
  ownerUsername: string;
  ownerName: string;
  acquiredAt: string;
  expiresAt: string;
  expiresAtMs: number;
}

export interface ConcurrencyGuardSpec {
  type: 'soa_unique' | 'online_payment_unique' | 'rfp_unique';
  soaId?: string;
  accountNo?: string;
  year?: string;
  month?: string;
  transactionType?: string;
  allowDuplicateOverride?: boolean;
  rfpNo?: string;
  developer?: string;
  allowExistingRfpNo?: boolean;
  soaIds?: string[];
  onlineSoaIds?: string[];
}

export function buildForProcessLockKey(requestId: string): string {
  return `for_process:${requestId.trim().toLowerCase()}`;
}

export function buildRfpSoaLockKey(soaId: string): string {
  return `rfp_soa:${soaId.trim().toLowerCase()}`;
}

export function isConcurrencyConflictError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /\bCONFLICT:/i.test(msg);
}

export function formatConcurrencyConflictMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err || '');
  return msg.replace(/^.*?\bCONFLICT:\s*/i, '').trim() || msg;
}

async function callConcurrencyBridge<T = unknown>(
  dbConfig: DatabaseConfig,
  payload: Record<string, unknown>
): Promise<T | null> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    return null;
  }
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(dbConfig.appsScriptUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        ...payload,
      }),
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed: { ok?: boolean; error?: string; data?: T } | null = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (!res.ok || !parsed?.ok) {
      // Gracefully ignore if Apps Script hasn't been upgraded to v2.17.0 yet
      if (parsed?.error && /Unsupported operational action/i.test(parsed.error)) {
        return null;
      }
      throw new Error(parsed?.error || `Concurrency call failed (${res.status})`);
    }
    return (parsed.data ?? null) as T | null;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    throw err;
  } finally {
    window.clearTimeout(timeout);
  }
}

export interface OperationalDataVersions {
  soa: number;
  onlinePayment: number;
  rfp: number;
  updatedAt: number;
}

export interface SoftLocksPollResult {
  locks: SoftLockRecord[];
  dataVersions: OperationalDataVersions | null;
}

function normalizeDataVersions(raw: unknown): OperationalDataVersions | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.soa === 'undefined' &&
    typeof obj.onlinePayment === 'undefined' &&
    typeof obj.rfp === 'undefined' &&
    typeof obj.updatedAt === 'undefined'
  ) {
    return null;
  }
  return {
    soa: Number(obj.soa || 0),
    onlinePayment: Number(obj.onlinePayment || 0),
    rfp: Number(obj.rfp || 0),
    updatedAt: Number(obj.updatedAt || 0),
  };
}

/**
 * Returns true if any watched operational counter advanced since `prev`,
 * or if `prev` is null and `next.updatedAt` is newer than the current snapshot timestamp.
 */
export function hasDataVersionAdvanced(
  prev: OperationalDataVersions | null,
  next: OperationalDataVersions | null,
  watchedFields: Array<'soa' | 'onlinePayment' | 'rfp'>,
  snapshotLoadedAtMs?: number
): boolean {
  if (!next) return false;
  if (!prev) {
    // First poll after mount: only trigger if server had a write strictly newer than our cached snapshot
    if (snapshotLoadedAtMs && next.updatedAt > snapshotLoadedAtMs + 1500) {
      return watchedFields.some((f) => next[f] > 0);
    }
    return false;
  }
  return watchedFields.some(
    (f) =>
      next[f] > prev[f] ||
      (next.updatedAt > prev.updatedAt && next[f] > 0 && next[f] !== prev[f])
  );
}

export async function fetchSoftLocksWithVersions(
  dbConfig: DatabaseConfig
): Promise<SoftLocksPollResult> {
  try {
    const data = await callConcurrencyBridge<{
      locks?: SoftLockRecord[];
      dataVersions?: OperationalDataVersions;
    }>(dbConfig, {
      action: 'opsLockList',
    });
    return {
      locks: Array.isArray(data?.locks) ? data.locks : [],
      dataVersions: normalizeDataVersions(data?.dataVersions),
    };
  } catch {
    return { locks: [], dataVersions: null };
  }
}

export async function fetchSoftLocks(dbConfig: DatabaseConfig): Promise<SoftLockRecord[]> {
  const res = await fetchSoftLocksWithVersions(dbConfig);
  return res.locks;
}

export async function acquireSoftLocks(
  dbConfig: DatabaseConfig,
  params: {
    items: Array<{ key: string; scope: SoftLockScope; label: string; mode?: SoftLockMode }>;
    ownerUsername: string;
    ownerName: string;
    ttlMs?: number;
  }
): Promise<{ acquired: boolean; conflicts: SoftLockRecord[]; locks: SoftLockRecord[] }> {
  if (params.items.length === 0) {
    return { acquired: true, conflicts: [], locks: [] };
  }
  try {
    const data = await callConcurrencyBridge<{
      acquired: boolean;
      conflicts: SoftLockRecord[];
      locks: SoftLockRecord[];
    }>(dbConfig, {
      action: 'opsLockAcquire',
      items: params.items,
      ownerUsername: params.ownerUsername,
      ownerName: params.ownerName,
      ttlMs: params.ttlMs,
    });
    if (!data) {
      return { acquired: true, conflicts: [], locks: [] };
    }
    return {
      acquired: Boolean(data.acquired),
      conflicts: Array.isArray(data.conflicts) ? data.conflicts : [],
      locks: Array.isArray(data.locks) ? data.locks : [],
    };
  } catch {
    // Non-blocking fallback: Layer 1 ScriptLock still protects the write!
    return { acquired: true, conflicts: [], locks: [] };
  }
}

export async function releaseSoftLocks(
  dbConfig: DatabaseConfig,
  params: {
    ownerUsername: string;
    keys?: string[];
    scope?: SoftLockScope;
  }
): Promise<SoftLockRecord[]> {
  try {
    const data = await callConcurrencyBridge<{ releasedCount: number; locks: SoftLockRecord[] }>(
      dbConfig,
      {
        action: 'opsLockRelease',
        ownerUsername: params.ownerUsername,
        keys: params.keys || [],
        scope: params.scope || '',
      }
    );
    return Array.isArray(data?.locks) ? data.locks : [];
  } catch {
    return [];
  }
}

export async function forceReleaseSoftLocks(
  dbConfig: DatabaseConfig,
  params: {
    keys: string[];
    actorUsername: string;
  }
): Promise<SoftLockRecord[]> {
  const data = await callConcurrencyBridge<{ releasedCount: number; locks: SoftLockRecord[] }>(
    dbConfig,
    {
      action: 'opsLockForceRelease',
      keys: params.keys,
      actorUsername: params.actorUsername,
      auditMeta: {
        actorUsername: params.actorUsername,
        moduleSource: 'Concurrency',
      },
    }
  );
  return Array.isArray(data?.locks) ? data.locks : [];
}

/**
 * Helper: returns the foreign SoftLockRecord if held by ANOTHER user, or null if free/owned by self.
 */
export function getForeignLock(
  locksByKey: Map<string, SoftLockRecord>,
  key: string,
  currentUsername: string
): SoftLockRecord | null {
  const rec = locksByKey.get(key);
  if (!rec) return null;
  if (rec.ownerUsername.trim().toLowerCase() === currentUsername.trim().toLowerCase()) {
    return null;
  }
  return rec;
}
