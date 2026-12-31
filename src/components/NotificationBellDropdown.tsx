import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  BellRing,
  CheckCheck,
  Clock,
  CreditCard,
  Landmark,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import {
  fetchPortalNotifications,
  fireBrowserNotification,
  getBrowserNotificationPermission,
  markNotificationsRead,
  PortalNotificationItem,
  requestBrowserNotificationPermission,
} from '../services/notificationService';

interface NotificationBellDropdownProps {
  appsScriptUrl: string;
  identity:
    | { mode: 'desk'; token: string }
    | {
        mode: 'portal';
        username: string;
        canApprove: boolean;
        canToPay: boolean;
        canLiquidation: boolean;
        canGcash?: boolean;
      };
  onOpenDeepLink: (deepLink: string, item: PortalNotificationItem) => void;
  /** Optional poll interval in ms (defaults to 45s). */
  pollIntervalMs?: number;
  compact?: boolean;
}

const SEEN_TOAST_STORAGE_KEY = 'ubpp_notif_toasted_ids_v1';

function loadToastedIds(): Set<string> {
  try {
    const raw = localStorage.getItem(SEEN_TOAST_STORAGE_KEY);
    if (!raw) return new Set();
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr.slice(-150) : []);
  } catch {
    return new Set();
  }
}

function saveToastedIds(set: Set<string>): void {
  try {
    localStorage.setItem(SEEN_TOAST_STORAGE_KEY, JSON.stringify(Array.from(set).slice(-150)));
  } catch {
    // ignore storage errors
  }
}

function formatRelativeTime(iso: string): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  const diffMin = Math.floor((Date.now() - t) / 60000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const d = new Date(t);
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

function categoryVisual(category: string): { icon: typeof Bell; pillClass: string; label: string } {
  switch (category) {
    case 'DESK_PAST_DUE':
      return {
        icon: AlertTriangle,
        pillClass: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
        label: 'Past Due',
      };
    case 'DESK_DUE_TODAY':
      return {
        icon: Clock,
        pillClass: 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
        label: 'Due Today',
      };
    case 'DESK_NEXT_DUE':
      return {
        icon: Clock,
        pillClass: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
        label: 'Next Due',
      };
    case 'DESK_FOR_RFP':
      return {
        icon: CreditCard,
        pillClass: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300',
        label: 'For RFP',
      };
    case 'DESK_LIQUIDATION':
      return {
        icon: Landmark,
        pillClass: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
        label: 'Liquidation',
      };
    case 'DESK_CRITICAL_GL':
      return {
        icon: AlertTriangle,
        pillClass: 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300',
        label: 'Critical GL',
      };
    case 'APPROVAL':
    case 'APPROVAL_DECISION':
      return {
        icon: ShieldCheck,
        pillClass: 'bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300',
        label: category === 'APPROVAL' ? 'Approval' : 'Decision',
      };
    case 'GCASH':
      return {
        icon: Wallet,
        pillClass: 'bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300',
        label: 'GCash',
      };
    default:
      return {
        icon: Bell,
        pillClass: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
        label: 'Alert',
      };
  }
}

export function NotificationBellDropdown({
  appsScriptUrl,
  identity,
  onOpenDeepLink,
  pollIntervalMs = 45000,
  compact = false,
}: NotificationBellDropdownProps) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PortalNotificationItem[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [digestTimePht, setDigestTimePht] = useState('07:00');
  const [loading, setLoading] = useState(false);
  const [perm, setPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getBrowserNotificationPermission()
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const toastedRef = useRef<Set<string>>(loadToastedIds());
  const initialLoadedRef = useRef(false);

  const refreshFeed = useCallback(
    async (silent = false) => {
      if (!appsScriptUrl) return;
      if (!silent) setLoading(true);
      try {
        const res = await fetchPortalNotifications(appsScriptUrl, identity);
        setItems(res.items || []);
        setUnreadCount(res.unreadCount || 0);
        if (res.config?.digestTimePht) {
          setDigestTimePht(res.config.digestTimePht);
        }

        // Fire OS browser notifications for newly-arrived unread items (when browser permission is granted)
        const freshUnread = (res.items || []).filter(
          (it) => !it.isRead && !toastedRef.current.has(it.notifId)
        );
        if (freshUnread.length > 0 && getBrowserNotificationPermission() === 'granted') {
          // On very first load, cap burst to 3 most recent to avoid flooding; on live polls fire all new
          const toFire = initialLoadedRef.current ? freshUnread.slice(0, 6) : freshUnread.slice(0, 3);
          for (const it of toFire) {
            fireBrowserNotification(it, () => onOpenDeepLink(it.deepLink, it));
            toastedRef.current.add(it.notifId);
          }
          for (const it of freshUnread) toastedRef.current.add(it.notifId);
          saveToastedIds(toastedRef.current);
        } else if (freshUnread.length > 0 && !initialLoadedRef.current) {
          // Mark existing unseen ids only if permission is granted later
        }
        initialLoadedRef.current = true;
      } catch {
        // Non-blocking (graceful if Code.gs v2.18.0 not deployed yet)
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [appsScriptUrl, identity, onOpenDeepLink]
  );

  useEffect(() => {
    void refreshFeed(true);
    const id = window.setInterval(() => {
      if (!document.hidden) void refreshFeed(true);
    }, pollIntervalMs);
    const onFocus = () => {
      if (!document.hidden) void refreshFeed(true);
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [refreshFeed, pollIntervalMs]);

  useEffect(() => {
    if (!open) return;
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [open]);

  const handleEnableBrowserAlerts = async () => {
    const nextPerm = await requestBrowserNotificationPermission();
    setPerm(nextPerm);
    if (nextPerm === 'granted') {
      fireBrowserNotification({
        notifId: `test-${Date.now()}`,
        title: 'Notifications Enabled',
        body: `You will receive real-time alerts and ${digestTimePht} PHT daily reminders.`,
      });
    }
  };

  const handleClickItem = async (item: PortalNotificationItem) => {
    setOpen(false);
    onOpenDeepLink(item.deepLink, item);
    if (!item.isRead) {
      setItems((prev) =>
        prev.map((x) => (x.notifId === item.notifId ? { ...x, isRead: true } : x))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      try {
        await markNotificationsRead(
          appsScriptUrl,
          identity.mode === 'desk' ? { token: identity.token } : { username: identity.username },
          { notifId: item.notifId }
        );
      } catch {
        // non-blocking
      }
    }
  };

  const handleMarkAllRead = async () => {
    if (unreadCount === 0) return;
    setItems((prev) => prev.map((x) => ({ ...x, isRead: true })));
    setUnreadCount(0);
    try {
      await markNotificationsRead(
        appsScriptUrl,
        identity.mode === 'desk' ? { token: identity.token } : { username: identity.username },
        { markAll: true }
      );
    } catch {
      // non-blocking
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void refreshFeed(false);
        }}
        title={`Notifications${unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`}
        aria-label="Notifications"
        className={`relative inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors hover:bg-slate-50 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 ${
          compact ? 'h-8 w-8' : 'h-8 w-8'
        }`}
      >
        {unreadCount > 0 ? (
          <BellRing className="h-4 w-4 text-blue-600 dark:text-blue-400" />
        ) : (
          <Bell className="h-4 w-4" />
        )}
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-rose-600 px-1 font-mono text-[9.5px] font-bold text-white tabular-nums">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className={
            compact
              ? 'fixed inset-x-3 top-14 z-50 mx-auto max-w-[400px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900'
              : 'fixed inset-x-3 top-14 z-50 mx-auto max-w-[400px] overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mx-0 sm:mt-2 sm:w-96 sm:max-w-[92vw]'
          }
        >
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2.5 dark:border-slate-700 dark:bg-slate-800/80">
            <div>
              <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                Notifications {unreadCount > 0 ? `(${unreadCount} unread)` : ''}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400">
                Daily alerts at {digestTimePht} PHT · Real-time approvals
              </div>
            </div>
            <div className="flex items-center gap-1">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={() => void handleMarkAllRead()}
                  title="Mark all as read"
                  className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300"
                >
                  <CheckCheck className="h-3 w-3" />
                  Read All
                </button>
              )}
              <button
                type="button"
                onClick={() => void refreshFeed(false)}
                disabled={loading}
                title="Refresh notifications"
                className="rounded p-1 text-slate-500 hover:bg-slate-200/70 dark:text-slate-400 dark:hover:bg-slate-700"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {perm !== 'granted' && perm !== 'unsupported' && (
            <div className="flex items-center justify-between gap-2 border-b border-blue-200 bg-blue-50/70 px-3 py-2 text-[11px] dark:border-blue-900/60 dark:bg-blue-950/40">
              <span className="text-blue-900 dark:text-blue-200">
                {perm === 'denied'
                  ? 'Browser alerts blocked in site settings.'
                  : 'Enable OS pop-up alerts on this device?'}
              </span>
              {perm !== 'denied' && (
                <button
                  type="button"
                  onClick={() => void handleEnableBrowserAlerts()}
                  className="shrink-0 rounded bg-blue-700 px-2 py-1 text-[10.5px] font-semibold text-white hover:bg-blue-800"
                >
                  Enable Alerts
                </button>
              )}
            </div>
          )}

          <div className="max-h-[60vh] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800">
            {items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                {loading ? 'Loading notifications…' : 'No notifications yet.'}
              </div>
            ) : (
              items.map((item) => {
                const vis = categoryVisual(item.category);
                const Icon = vis.icon;
                return (
                  <button
                    key={item.notifId}
                    type="button"
                    onClick={() => void handleClickItem(item)}
                    className={`flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors ${
                      item.isRead
                        ? 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        : 'bg-blue-50/40 hover:bg-blue-50/80 dark:bg-blue-950/25 dark:hover:bg-blue-950/40'
                    }`}
                  >
                    <span className={`mt-0.5 shrink-0 rounded-md p-1.5 ${vis.pillClass}`}>
                      <Icon className="h-3.5 w-3.5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                          {item.title}
                        </span>
                        <span className="shrink-0 text-[10px] text-slate-400">
                          {formatRelativeTime(item.createdAt)}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] leading-snug text-slate-600 dark:text-slate-300">
                        {item.body}
                      </p>
                    </div>
                    {!item.isRead && (
                      <span
                        className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-blue-600"
                        aria-label="Unread"
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
