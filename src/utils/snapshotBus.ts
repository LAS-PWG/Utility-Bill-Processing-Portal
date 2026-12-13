import { BillingWorkspaceSnapshot } from '../types/billing';

type SnapshotListener = (snapshot: BillingWorkspaceSnapshot) => void;
const listeners = new Set<SnapshotListener>();

export function emitBillingSnapshotUpdate(snapshot: BillingWorkspaceSnapshot): void {
  for (const fn of listeners) {
    try {
      fn(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeBillingSnapshotUpdates(listener: SnapshotListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
