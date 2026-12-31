import { ApprovalRequestRecord } from '../types/approval';

export type PortalNotificationCategory =
  | 'DESK_PAST_DUE'
  | 'DESK_DUE_TODAY'
  | 'DESK_NEXT_DUE'
  | 'DESK_FOR_RFP'
  | 'DESK_LIQUIDATION'
  | 'DESK_CRITICAL_GL'
  | 'APPROVAL'
  | 'APPROVAL_DECISION'
  | 'GCASH'
  | 'SYSTEM';

export interface PortalNotificationItem {
  notifId: string;
  createdAt: string;
  category: PortalNotificationCategory | string;
  eventKey: string;
  targetScope: string;
  targetUser: string;
  title: string;
  body: string;
  deepLink: string;
  isRead: boolean;
}

export interface NotificationScheduleConfig {
  digestEnabled: boolean;
  digestTimePht: string; // HH:mm
  lastDigestDatePht: string;
  lastDigestCount: number;
  pushRelayUrl: string;
}

export interface NotificationFeedResponse {
  items: PortalNotificationItem[];
  unreadCount: number;
  config: NotificationScheduleConfig;
}

async function postNotifBridge<T>(appsScriptUrl: string, payload: Record<string, unknown>): Promise<T> {
  const res = await fetch(appsScriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  const json = await res.json();
  if (!json?.ok) {
    throw new Error(json?.error || 'Notification service request failed.');
  }
  return json.data as T;
}

export async function fetchPortalNotifications(
  appsScriptUrl: string,
  params:
    | { mode: 'desk'; token: string }
    | {
        mode: 'portal';
        username: string;
        canApprove: boolean;
        canToPay: boolean;
        canLiquidation: boolean;
        canGcash?: boolean;
      }
): Promise<NotificationFeedResponse> {
  if (params.mode === 'desk') {
    return postNotifBridge<NotificationFeedResponse>(appsScriptUrl, {
      action: 'notifRead',
      token: params.token,
    });
  }
  return postNotifBridge<NotificationFeedResponse>(appsScriptUrl, {
    action: 'notifRead',
    username: params.username,
    canApprove: params.canApprove,
    canToPay: params.canToPay,
    canLiquidation: params.canLiquidation,
    canGcash: Boolean(params.canGcash),
  });
}

export async function markNotificationsRead(
  appsScriptUrl: string,
  identity: { token: string } | { username: string },
  opts: { notifId?: string; notifIds?: string[]; markAll?: boolean }
): Promise<{ updated: number }> {
  return postNotifBridge<{ updated: number }>(appsScriptUrl, {
    action: 'notifMarkRead',
    ...identity,
    ...opts,
  });
}

export async function fetchNotificationConfig(
  appsScriptUrl: string
): Promise<NotificationScheduleConfig> {
  return postNotifBridge<NotificationScheduleConfig>(appsScriptUrl, {
    action: 'notifGetConfig',
  });
}

export async function saveNotificationConfig(
  appsScriptUrl: string,
  partial: Partial<NotificationScheduleConfig>
): Promise<NotificationScheduleConfig> {
  return postNotifBridge<NotificationScheduleConfig>(appsScriptUrl, {
    action: 'notifSaveConfig',
    ...partial,
  });
}

export async function runDailyDeskNotificationsNow(
  appsScriptUrl: string,
  actorUsername: string,
  force = true
): Promise<{
  skipped: boolean;
  datePht: string;
  createdCount: number;
  notifications?: Array<{ id: string; category: string; title: string }>;
}> {
  return postNotifBridge(appsScriptUrl, {
    action: 'notifRunDailyDigest',
    actorUsername,
    force,
  });
}

export async function pushGcashSnapshotNotification(
  appsScriptUrl: string,
  payload: {
    actorUsername: string;
    title: string;
    body: string;
  }
): Promise<{ notifId: string; title: string; body: string }> {
  return postNotifBridge(appsScriptUrl, {
    action: 'notifPushGcashSnapshot',
    actorUsername: payload.actorUsername,
    title: payload.title,
    body: payload.body,
  });
}

export async function fetchDeskApprovalRequests(
  appsScriptUrl: string,
  token: string
): Promise<ApprovalRequestRecord[]> {
  const res = await postNotifBridge<{
    headers: string[];
    rows: Array<{ rowIndex: number; values: string[] }>;
  }>(appsScriptUrl, {
    action: 'deskReadApprovals',
    token,
  });
  const headers = (res.headers || []).map((h) => String(h || '').trim().toLowerCase());
  const idx = (name: string) => headers.indexOf(name.toLowerCase());
  const iId = idx('approval id');
  const iType = idx('request type');
  const iStatus = idx('status');
  const iLabel = idx('target label');
  const iKey = idx('target key');
  const iSum = idx('summary');
  const iReason = idx('reason');
  const iDiff = idx('diff json');
  const iPayload = idx('payload json');
  const iReqBy = idx('requested by');
  const iReqName = idx('requested by name');
  const iReqAt = idx('requested at');
  const iRevBy = idx('reviewed by');
  const iRevAt = idx('reviewed at');
  const iRemarks = idx('reviewer remarks');

  return (res.rows || [])
    .map((r) => {
      const v = r.values || [];
      const get = (i: number) => (i >= 0 ? String(v[i] || '').trim() : '');
      return {
        rowIndex: r.rowIndex,
        approvalId: get(iId),
        requestType: (get(iType) || 'SOA_EDIT') as ApprovalRequestRecord['requestType'],
        status: (get(iStatus) || 'Pending') as ApprovalRequestRecord['status'],
        targetLabel: get(iLabel),
        targetKey: get(iKey),
        summary: get(iSum),
        reason: get(iReason),
        diffJson: get(iDiff) || '[]',
        payloadJson: get(iPayload) || '{}',
        requestedBy: get(iReqBy),
        requestedByName: get(iReqName) || get(iReqBy),
        requestedAt: get(iReqAt),
        reviewedBy: get(iRevBy),
        reviewedAt: get(iRevAt),
        reviewerRemarks: get(iRemarks),
      };
    })
    .filter((a) => Boolean(a.approvalId))
    .sort((a, b) => (b.requestedAt || '').localeCompare(a.requestedAt || ''));
}

export function getBrowserNotificationPermission(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<
  NotificationPermission | 'unsupported'
> {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  try {
    return await Notification.requestPermission();
  } catch {
    return Notification.permission;
  }
}

export function fireBrowserNotification(
  item: Pick<PortalNotificationItem, 'notifId' | 'title' | 'body'>,
  onClick?: () => void
): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const n = new Notification(item.title, {
      body: item.body,
      tag: item.notifId,
      icon: '/pwa-192x192.png',
    });
    if (onClick) {
      n.onclick = () => {
        window.focus();
        onClick();
        n.close();
      };
    }
  } catch {
    // Some mobile browsers require ServiceWorkerRegistration.showNotification
    if ('serviceWorker' in navigator) {
      void navigator.serviceWorker.ready
        .then((reg) =>
          reg.showNotification(item.title, {
            body: item.body,
            tag: item.notifId,
            icon: '/pwa-192x192.png',
          })
        )
        .catch(() => {});
    }
  }
}
