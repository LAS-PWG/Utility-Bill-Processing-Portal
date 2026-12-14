import { CreateRfpLineInput } from '../types/billing';
import { normalizeAccountKey, todayIsoDate } from '../services/billingService';

const PENDING_RFP_LOCK_STORAGE_KEY = 'ubpp_pending_rfp_lock_v2';
const LEGACY_PENDING_PRINTED_KEY = 'ubpp_pending_printed_rfp_v1';
export const PENDING_RFP_LOCK_EVENT = 'ubpp-pending-rfp-lock-changed';

export interface PendingRfpLockRecord {
  username: string;
  createSource: 'soa_regular' | 'online_liquidation';
  rfpPayType: string;
  rfpDate: string;
  expectedEbanking: string;
  developer: string;
  payee: string;
  totalAmount: number;
  openedAt: string;
  printedAt?: string;
  printedJobs: string[];
  wasPrinted: boolean;
  lines: CreateRfpLineInput[];
}

export function buildRfpLinesSignature(
  lines: Array<{ soaId: string; accountNo: string }>
): string {
  return lines
    .map(
      (l) =>
        `${(l.soaId || '').trim().toLowerCase()}|${normalizeAccountKey(l.accountNo || '')}`
    )
    .sort()
    .join(';;');
}

function normalizeUserKey(username: string): string {
  return (username || '').trim().toLowerCase();
}

function readAllLockRecords(): Record<string, PendingRfpLockRecord> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = window.localStorage.getItem(PENDING_RFP_LOCK_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    return parsed as Record<string, PendingRfpLockRecord>;
  } catch {
    return {};
  }
}

function writeAllLockRecords(map: Record<string, PendingRfpLockRecord>): void {
  if (typeof window === 'undefined') return;
  try {
    const keys = Object.keys(map);
    if (keys.length === 0) {
      window.localStorage.removeItem(PENDING_RFP_LOCK_STORAGE_KEY);
    } else {
      window.localStorage.setItem(PENDING_RFP_LOCK_STORAGE_KEY, JSON.stringify(map));
    }
    window.localStorage.removeItem(LEGACY_PENDING_PRINTED_KEY);
    window.dispatchEvent(new CustomEvent(PENDING_RFP_LOCK_EVENT));
  } catch {
    // ignore storage quota errors
  }
}

export function loadPendingRfpLock(username: string): PendingRfpLockRecord | null {
  if (typeof window === 'undefined') return null;
  const key = normalizeUserKey(username);
  if (!key) return null;

  const all = readAllLockRecords();
  const existing = all[key];
  if (existing && Array.isArray(existing.lines) && existing.lines.length > 0) {
    return {
      username: existing.username || username,
      createSource:
        existing.createSource === 'online_liquidation' ? 'online_liquidation' : 'soa_regular',
      rfpPayType: existing.rfpPayType === 'E-Banking' ? 'E-Banking' : 'Cheque',
      rfpDate:
        typeof existing.rfpDate === 'string' && existing.rfpDate
          ? existing.rfpDate
          : todayIsoDate(),
      expectedEbanking:
        typeof existing.expectedEbanking === 'string' ? existing.expectedEbanking : '',
      developer: typeof existing.developer === 'string' ? existing.developer : '',
      payee: typeof existing.payee === 'string' ? existing.payee : '',
      totalAmount: typeof existing.totalAmount === 'number' ? existing.totalAmount : 0,
      openedAt:
        typeof existing.openedAt === 'string' ? existing.openedAt : new Date().toISOString(),
      printedAt: typeof existing.printedAt === 'string' ? existing.printedAt : undefined,
      printedJobs: Array.isArray(existing.printedJobs)
        ? existing.printedJobs.filter((j): j is string => typeof j === 'string')
        : [],
      wasPrinted: Boolean(existing.wasPrinted),
      lines: existing.lines,
    };
  }

  // Graceful one-time migration from v1.15.2 legacy storage key if present
  try {
    const legacyRaw = window.localStorage.getItem(LEGACY_PENDING_PRINTED_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw) as Partial<PendingRfpLockRecord>;
      if (legacy && Array.isArray(legacy.lines) && legacy.lines.length > 0) {
        const migrated: PendingRfpLockRecord = {
          username,
          createSource:
            legacy.createSource === 'online_liquidation' ? 'online_liquidation' : 'soa_regular',
          rfpPayType: legacy.rfpPayType === 'E-Banking' ? 'E-Banking' : 'Cheque',
          rfpDate:
            typeof legacy.rfpDate === 'string' && legacy.rfpDate
              ? legacy.rfpDate
              : todayIsoDate(),
          expectedEbanking:
            typeof legacy.expectedEbanking === 'string' ? legacy.expectedEbanking : '',
          developer: typeof legacy.developer === 'string' ? legacy.developer : '',
          payee: typeof legacy.payee === 'string' ? legacy.payee : '',
          totalAmount: typeof legacy.totalAmount === 'number' ? legacy.totalAmount : 0,
          openedAt:
            typeof legacy.printedAt === 'string' ? legacy.printedAt : new Date().toISOString(),
          printedAt: typeof legacy.printedAt === 'string' ? legacy.printedAt : undefined,
          printedJobs: Array.isArray(legacy.printedJobs)
            ? legacy.printedJobs.filter((j): j is string => typeof j === 'string')
            : [],
          wasPrinted: true,
          lines: legacy.lines,
        };
        savePendingRfpLock(migrated);
        return migrated;
      }
    }
  } catch {
    // ignore malformed legacy payload
  }

  return null;
}

export function savePendingRfpLock(record: PendingRfpLockRecord): void {
  const key = normalizeUserKey(record.username);
  if (!key) return;
  const all = readAllLockRecords();
  all[key] = record;
  writeAllLockRecords(all);
}

export function clearPendingRfpLock(username: string): void {
  const key = normalizeUserKey(username);
  if (!key) return;
  const all = readAllLockRecords();
  if (key in all) {
    delete all[key];
    writeAllLockRecords(all);
  } else if (typeof window !== 'undefined') {
    window.localStorage.removeItem(LEGACY_PENDING_PRINTED_KEY);
    window.dispatchEvent(new CustomEvent(PENDING_RFP_LOCK_EVENT));
  }
}

export function subscribePendingRfpLock(callback: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onCustom = () => callback();
  const onStorage = (e: StorageEvent) => {
    if (e.key === PENDING_RFP_LOCK_STORAGE_KEY || e.key === LEGACY_PENDING_PRINTED_KEY) {
      callback();
    }
  };
  window.addEventListener(PENDING_RFP_LOCK_EVENT, onCustom);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(PENDING_RFP_LOCK_EVENT, onCustom);
    window.removeEventListener('storage', onStorage);
  };
}
