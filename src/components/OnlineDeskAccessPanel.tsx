import { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Check,
  Clock,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  Play,
  Plus,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
} from 'lucide-react';
import {
  OnlineDeskAccessRecord,
  OnlineDeskRoleScope,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  PrfScheduleImportPreview,
  buildOnlineDeskUrl,
  commitPrfScheduleImport,
  createOnlineDeskAccess,
  listOnlineDeskAccess,
  previewPrfScheduleImport,
  rotateOnlineDeskAccessToken,
  updateOnlineDeskAccess,
} from '../services/onlineDeskService';
import { fetchBillingWorkspaceSnapshot } from '../services/billingService';
import {
  fetchNotificationConfig,
  NotificationScheduleConfig,
  runDailyDeskNotificationsNow,
  saveNotificationConfig,
} from '../services/notificationService';

interface OnlineDeskAccessPanelProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  isFullAdmin: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  /** Optional focused view for clean Admin Console tab separation ('all' renders everything). */
  section?: 'all' | 'links' | 'notifications' | 'prf_import';
}

const SCOPE_LABELS: Record<OnlineDeskRoleScope, { label: string; badge: string; desc: string }> = {
  online_payer: {
    label: 'Online Payer (Tabs 1–2)',
    badge: 'bg-sky-50 text-sky-800 border-sky-200',
    desc: 'Can view To Pay Online, mark bills paid with fees, and check Paid Online · Awaiting RFP.',
  },
  liquidation_gl: {
    label: 'Liquidation & GL (Tab 3)',
    badge: 'bg-violet-50 text-violet-800 border-violet-200',
    desc: 'Can log GL_Tracker milestones, tag Replenished dates, and view Awaiting RFP status.',
  },
  accounting_view: {
    label: 'Accounting View (Liquidation · View Only)',
    badge: 'bg-teal-50 text-teal-800 border-teal-200',
    desc: 'Liquidation tab only. View GL milestones & history; no GL tagging, no Paid/Replenished tagging.',
  },
  all: {
    label: 'All 3 Tabs + GCash View (Full PIC)',
    badge: 'bg-emerald-50 text-emerald-800 border-emerald-200',
    desc: 'Full Online Payment Desk access across Tabs 1–3, Borrowed, plus GCash Ledger (View Only).',
  },
  desk_approvals_gcash: {
    label: 'Executive Desk (Online + Approvals + GCash View)',
    badge: 'bg-indigo-50 text-indigo-800 border-indigo-200',
    desc: 'Mobile Hub launcher with Full Online Desk, Approvals Queue (Approve/Reject), GCash Ledger (View Only), and Real-Time + Daily Notifications.',
  },
};

export function OnlineDeskAccessPanel({
  currentUser,
  dbConfig,
  isFullAdmin,
  onRequestConfirm,
  section = 'all',
}: OnlineDeskAccessPanelProps) {
  const showLinks = section === 'all' || section === 'links';
  const showNotif = section === 'all' || section === 'notifications';
  const showPrfImport = section === 'all' || section === 'prf_import';
  const [records, setRecords] = useState<OnlineDeskAccessRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // Create form
  const [picName, setPicName] = useState('');
  const [roleScope, setRoleScope] = useState<OnlineDeskRoleScope>('online_payer');
  const [notes, setNotes] = useState('');
  const [creating, setCreating] = useState(false);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Non-destructive PRF Schedule Import
  const [importPreview, setImportPreview] = useState<PrfScheduleImportPreview | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importNotice, setImportNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  // Adjustable Daily Notification Schedule (PHT)
  const [notifConfig, setNotifConfig] = useState<NotificationScheduleConfig>({
    digestEnabled: true,
    digestTimePht: '07:00',
    lastDigestDatePht: '',
    lastDigestCount: 0,
    pushRelayUrl: '',
  });
  const [notifBusy, setNotifBusy] = useState(false);
  const [notifNotice, setNotifNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    if (!dbConfig.appsScriptUrl) return;
    fetchNotificationConfig(dbConfig.appsScriptUrl)
      .then((cfg) => setNotifConfig(cfg))
      .catch(() => {});
  }, [dbConfig.appsScriptUrl]);

  const handleSaveNotifSchedule = async () => {
    if (!dbConfig.appsScriptUrl) return;
    setNotifBusy(true);
    setNotifNotice(null);
    try {
      const saved = await saveNotificationConfig(dbConfig.appsScriptUrl, {
        digestEnabled: notifConfig.digestEnabled,
        digestTimePht: notifConfig.digestTimePht,
      });
      setNotifConfig(saved);
      setNotifNotice({
        tone: 'success',
        text: `Daily Desk alert schedule saved (${saved.digestEnabled ? `${saved.digestTimePht} PHT` : 'Paused'}).`,
      });
    } catch (err) {
      setNotifNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to save notification schedule.',
      });
    } finally {
      setNotifBusy(false);
    }
  };

  const handleRunDailyAlertsNow = async () => {
    if (!dbConfig.appsScriptUrl) return;
    setNotifBusy(true);
    setNotifNotice(null);
    try {
      const res = await runDailyDeskNotificationsNow(dbConfig.appsScriptUrl, currentUser.username, true);
      setNotifConfig((prev) => ({
        ...prev,
        lastDigestDatePht: res.datePht,
        lastDigestCount: res.createdCount,
      }));
      setNotifNotice({
        tone: 'success',
        text: `Generated ${res.createdCount} separate alert${res.createdCount === 1 ? '' : 's'} for ${res.datePht} (excluding Accounting View).`,
      });
    } catch (err) {
      setNotifNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to run daily alerts.',
      });
    } finally {
      setNotifBusy(false);
    }
  };

  const loadList = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await listOnlineDeskAccess(dbConfig);
      setRecords(list);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to load Online Payment Desk access links (ensure Code.gs v2.13.0 is deployed).'
      );
    } finally {
      setLoading(false);
    }
  }, [dbConfig]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!picName.trim()) return;
    setCreating(true);
    setNotice(null);
    try {
      const created = await createOnlineDeskAccess(dbConfig, {
        picName: picName.trim(),
        roleScope,
        notes: notes.trim(),
        actorUsername: currentUser.username,
      });
      setRecords((prev) => [...prev, created]);
      setPicName('');
      setNotes('');
      setNotice({
        tone: 'success',
        text: `Created private Online Payment Desk link for ${created.picName}. Click "Copy Link" to share privately.`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to create PIC link.',
      });
    } finally {
      setCreating(false);
    }
  };

  const handleCopyLink = async (rec: OnlineDeskAccessRecord) => {
    const url = buildOnlineDeskUrl(rec.token);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(rec.accessId);
      window.setTimeout(() => setCopiedId((prev) => (prev === rec.accessId ? null : prev)), 2000);
    } catch {
      window.prompt('Copy this private Online Payment Desk link:', url);
    }
  };

  const handleChangeScope = async (
    rec: OnlineDeskAccessRecord,
    nextScope: OnlineDeskRoleScope
  ) => {
    if (nextScope === rec.roleScope) return;
    setBusyId(rec.accessId);
    setNotice(null);
    try {
      const updated = await updateOnlineDeskAccess(dbConfig, {
        accessId: rec.accessId,
        roleScope: nextScope,
        actorUsername: currentUser.username,
      });
      setRecords((prev) => prev.map((r) => (r.accessId === rec.accessId ? updated : r)));
      setNotice({
        tone: 'success',
        text: `Updated ${rec.picName}'s scope to ${SCOPE_LABELS[updated.roleScope]?.label || updated.roleScope}.`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Unable to update PIC scope.',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleStatus = (rec: OnlineDeskAccessRecord) => {
    const nextStatus = rec.status === 'active' ? 'revoked' : 'active';
    onRequestConfirm({
      title: nextStatus === 'revoked' ? `Revoke Link for ${rec.picName}` : `Re-activate Link for ${rec.picName}`,
      description:
        nextStatus === 'revoked'
          ? `Immediately blocks ${rec.picName}'s Online Payment Desk bookmark on their next click. Zero Code.gs redeploy required.`
          : `Restores ${rec.picName}'s Online Payment Desk bookmark immediately.`,
      confirmLabel: nextStatus === 'revoked' ? 'Revoke Access' : 'Re-activate',
      tone: nextStatus === 'revoked' ? 'danger' : 'primary',
      onConfirm: async () => {
        setBusyId(rec.accessId);
        setNotice(null);
        try {
          const updated = await updateOnlineDeskAccess(dbConfig, {
            accessId: rec.accessId,
            status: nextStatus,
            actorUsername: currentUser.username,
          });
          setRecords((prev) => prev.map((r) => (r.accessId === updated.accessId ? updated : r)));
          setNotice({
            tone: 'success',
            text: `${rec.picName} link is now ${nextStatus === 'revoked' ? 'Revoked' : 'Active'}.`,
          });
        } catch (err) {
          setNotice({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Failed to update status.',
          });
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleRotate = (rec: OnlineDeskAccessRecord) => {
    onRequestConfirm({
      title: `Rotate Token for ${rec.picName}`,
      description: `Invalidates ${rec.picName}'s old bookmark URL immediately and generates a brand-new private link.`,
      confirmLabel: 'Rotate Token',
      tone: 'danger',
      onConfirm: async () => {
        setBusyId(rec.accessId);
        setNotice(null);
        try {
          const rotated = await rotateOnlineDeskAccessToken(
            dbConfig,
            rec.accessId,
            currentUser.username
          );
          setRecords((prev) => prev.map((r) => (r.accessId === rotated.accessId ? rotated : r)));
          setNotice({
            tone: 'success',
            text: `Rotated token for ${rec.picName}. Copy and send their new bookmark link.`,
          });
        } catch (err) {
          setNotice({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Failed to rotate token.',
          });
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handlePreviewImport = async () => {
    setImportBusy(true);
    setImportNotice(null);
    try {
      const snap = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, { forceRefresh: true });
      const prev = await previewPrfScheduleImport(dbConfig, snap);
      setImportPreview(prev);
    } catch (err) {
      setImportNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to preview PRF Schedule import.',
      });
    } finally {
      setImportBusy(false);
    }
  };

  const handleCommitImport = () => {
    if (!importPreview) return;
    onRequestConfirm({
      title: 'Import Historical Data from PRF Schedule (Non-Destructive)',
      description:
        'Backfills missing Payment Dates & Fees onto Online_Payment, missing Replenishment Dates onto Online_Replenishment, and appends deduplicated GL_Tracker milestones. Existing native entries are never overwritten; PRF_Outbound_Feed remains active.',
      details: [
        `Online_Payment rows to backfill: ${importPreview.onlinePaymentMatches.length} (${importPreview.skippedAlreadyNativePaid} native already filled)`,
        `Online_Replenishment dates to backfill: ${importPreview.replenishmentMatches.length} (${importPreview.skippedAlreadyReplenished} already tagged)`,
        `GL_Tracker rows scanned: ${importPreview.glTrackerRowsToImport.length} (deduplicated server-side)`,
      ],
      confirmLabel: 'Run Import',
      tone: 'primary',
      onConfirm: async () => {
        setImportBusy(true);
        setImportNotice(null);
        try {
          const res = await commitPrfScheduleImport(
            dbConfig,
            importPreview,
            currentUser.username
          );
          setImportNotice({
            tone: 'success',
            text: `Imported cleanly — Online_Payment: +${res.onlinePaymentsUpdated}, Replenishment: +${res.replenishmentsUpdated}, GL_Tracker: +${res.glRowsAppended} (${res.glRowsSkipped} duplicates skipped).`,
          });
          setImportPreview(null);
        } catch (err) {
          setImportNotice({
            tone: 'error',
            text: err instanceof Error ? err.message : 'Import failed.',
          });
        } finally {
          setImportBusy(false);
        }
      },
    });
  };

  return (
    <div className="space-y-6">
      {/* Header / Explainer Card */}
      {showNotif && isFullAdmin && (
        <div className="rounded-xl border border-blue-200 bg-white p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-blue-700" />
              <div>
                <div className="text-sm font-semibold text-slate-900">
                  Daily Desk Notification Schedule (Excludes Accounting View)
                </div>
                <div className="text-xs text-slate-600">
                  Sends separate alerts for Past Due, Due Today, Next Due, For RFP, Liquidation, and Critical GL · Real-time Approvals &amp; Manual GCash Snapshots always active.
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700">
                <input
                  type="checkbox"
                  checked={notifConfig.digestEnabled}
                  onChange={(e) =>
                    setNotifConfig((prev) => ({ ...prev, digestEnabled: e.target.checked }))
                  }
                  className="h-3.5 w-3.5 rounded accent-blue-700"
                />
                Enabled
              </label>
              <label className="inline-flex items-center gap-1.5 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700">
                <Clock className="h-3.5 w-3.5 text-slate-400" />
                <span>PHT Time</span>
                <input
                  type="time"
                  value={notifConfig.digestTimePht}
                  onChange={(e) =>
                    setNotifConfig((prev) => ({ ...prev, digestTimePht: e.target.value }))
                  }
                  className="font-mono text-xs text-slate-900 focus:outline-none"
                />
              </label>
              <button
                type="button"
                disabled={notifBusy}
                onClick={() => void handleSaveNotifSchedule()}
                className="rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                Save Time
              </button>
              <button
                type="button"
                disabled={notifBusy}
                onClick={() => void handleRunDailyAlertsNow()}
                title="Generate today's 6 separate Desk alerts immediately"
                className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                Run Alerts Now
              </button>
            </div>
          </div>
          {notifNotice && (
            <div
              className={`mt-3 rounded px-3 py-2 text-xs font-medium ${
                notifNotice.tone === 'success'
                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border border-rose-200 bg-rose-50 text-rose-800'
              }`}
            >
              {notifNotice.text}
            </div>
          )}
        </div>
      )}

      {showLinks && (
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-indigo-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Online Payment Desk — Per-PIC Bookmark Access (No Login)
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Generate individual private bookmark links for your Online Payer PIC and Account Holder / GL Tracker PIC.
              Each link is server-validated against <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px]">Online_Desk_Access</code> in the User DB,
              automatically stamps the PIC&apos;s name in <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px]">Audit_Change_Log</code>,
              and blocks all non-desk tabs. Revoke or rotate anytime with zero redeploy.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadList()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {notice && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 text-xs font-medium ${
              notice.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {notice.text}
          </div>
        )}
        {error && (
          <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {error}
          </div>
        )}

        {/* Create New PIC Form */}
        {isFullAdmin && (
          <form
            onSubmit={handleCreate}
            className="mt-4 grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 sm:grid-cols-12"
          >
            <div className="sm:col-span-4">
              <label className="block text-[11px] font-semibold text-slate-700">
                PIC Full Name
              </label>
              <input
                type="text"
                value={picName}
                onChange={(e) => setPicName(e.target.value)}
                placeholder="e.g., Jonathan Merquiado"
                required
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="block text-[11px] font-semibold text-slate-700">
                Allowed Desk Scope
              </label>
              <select
                value={roleScope}
                onChange={(e) => setRoleScope(e.target.value as OnlineDeskRoleScope)}
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              >
                <option value="online_payer">Online Payer (Tabs 1–2: To Pay &amp; Awaiting RFP)</option>
                <option value="liquidation_gl">Liquidation &amp; GL (Tab 3 + Awaiting RFP View)</option>
                <option value="accounting_view">Accounting View (Liquidation Only · View GL)</option>
                <option value="all">All 3 Tabs + GCash View (Full PIC)</option>
                <option value="desk_approvals_gcash">Executive Desk (Online + Approvals + GCash View)</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-semibold text-slate-700">
                Notes (Optional)
              </label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g., GCash / Maya"
                className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
              />
            </div>
            <div className="flex items-end sm:col-span-2">
              <button
                type="submit"
                disabled={creating || !picName.trim()}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {creating ? 'Creating…' : 'Generate Link'}
              </button>
            </div>
          </form>
        )}

        {/* Active / Revoked PIC Links Table */}
        <div className="mt-4 overflow-x-auto rounded-lg border border-slate-200">
          <table className="min-w-full divide-y divide-slate-200 text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left">PIC Name</th>
                <th className="px-3 py-2 text-left">Scope</th>
                <th className="px-3 py-2 text-left">Status</th>
                <th className="px-3 py-2 text-left">Last Opened</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 bg-white">
              {records.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-6 text-center text-slate-500">
                    {loading
                      ? 'Loading Online Payment Desk links…'
                      : 'No PIC desk links created yet. Generate your first link above.'}
                  </td>
                </tr>
              ) : (
                records.map((rec) => {
                  const scopeInfo = SCOPE_LABELS[rec.roleScope] || SCOPE_LABELS.all;
                  const deskUrl = buildOnlineDeskUrl(rec.token);
                  return (
                    <tr key={rec.accessId} className="hover:bg-slate-50/70">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-900">{rec.picName}</div>
                        <div className="font-mono text-[10.5px] text-slate-500">
                          {rec.accessId}
                          {rec.notes ? ` · ${rec.notes}` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        {isFullAdmin ? (
                          <select
                            aria-label={`Scope for ${rec.picName}`}
                            value={rec.roleScope}
                            disabled={busyId === rec.accessId}
                            onChange={(e) =>
                              void handleChangeScope(rec, e.target.value as OnlineDeskRoleScope)
                            }
                            className={`rounded-md border px-2 py-0.5 text-[11px] font-medium focus:outline-none ${scopeInfo.badge}`}
                          >
                            <option value="online_payer">Online Payer (Tabs 1–2)</option>
                            <option value="liquidation_gl">Liquidation &amp; GL (Tab 3)</option>
                            <option value="accounting_view">Accounting View (View Only)</option>
                            <option value="all">All 3 Tabs + GCash View (Full PIC)</option>
                            <option value="desk_approvals_gcash">
                              Executive Desk (Online + Approvals + GCash)
                            </option>
                          </select>
                        ) : (
                          <span
                            className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium ${scopeInfo.badge}`}
                          >
                            {scopeInfo.label}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {rec.status === 'active' ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                            <ShieldCheck className="h-3 w-3" /> Active
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                            <ShieldAlert className="h-3 w-3" /> Revoked
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600">
                        {rec.lastUsedAt
                          ? new Date(rec.lastUsedAt).toLocaleString()
                          : 'Never opened'}
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopyLink(rec)}
                            disabled={rec.status !== 'active'}
                            className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40"
                          >
                            {copiedId === rec.accessId ? (
                              <>
                                <Check className="h-3 w-3" /> Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3 w-3" /> Copy Link
                              </>
                            )}
                          </button>
                          <a
                            href={deskUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                            title="Open Online Payment Desk as this PIC in a new tab"
                          >
                            <ExternalLink className="h-3 w-3" /> Open
                          </a>
                          {isFullAdmin && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleRotate(rec)}
                                disabled={busyId === rec.accessId}
                                className="inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100 disabled:opacity-50"
                                title="Invalidate old link and generate a new token"
                              >
                                <RotateCw className="h-3 w-3" /> Rotate
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleStatus(rec)}
                                disabled={busyId === rec.accessId}
                                className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold disabled:opacity-50 ${
                                  rec.status === 'active'
                                    ? 'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100'
                                    : 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                                }`}
                              >
                                {rec.status === 'active' ? 'Revoke' : 'Re-activate'}
                              </button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      )}

      {/* Non-Destructive One-Time Import from PRF Schedule */}
      {showPrfImport && (
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Download className="h-4 w-4 text-teal-600" />
              <h3 className="text-sm font-semibold text-slate-900">
                Non-Destructive Import from External PRF Schedule
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Backfills historical <strong>Payment Dates, Transaction/Transfer Fees, Channel/Source Fund</strong>,{' '}
              <strong>Liquidation Dates</strong>, and <strong>GL_Tracker</strong> milestones from{' '}
              <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px]">PRF Schedule</code> (strictly read-only) into{' '}
              <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px]">Utility Bill V2027</code>.
              Never overwrites native entries, and keeps <code className="rounded bg-slate-100 px-1 py-0.5 text-[11px]">PRF_Outbound_Feed</code> running in parallel.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handlePreviewImport()}
            disabled={importBusy || !isFullAdmin}
            className="inline-flex items-center gap-1.5 rounded-md border border-teal-300 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100 disabled:opacity-50"
          >
            <UserCheck className="h-3.5 w-3.5" />
            {importBusy ? 'Scanning PRF Schedule…' : 'Dry-Run Preview Import'}
          </button>
        </div>

        {importNotice && (
          <div
            className={`mt-3 rounded-lg border px-3 py-2 text-xs font-medium ${
              importNotice.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                : 'border-rose-200 bg-rose-50 text-rose-800'
            }`}
          >
            {importNotice.text}
          </div>
        )}

        {importPreview && (
          <div className="mt-4 rounded-lg border border-teal-200 bg-teal-50/40 p-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-md border border-slate-200 bg-white p-3">
                <div className="text-[11px] font-medium text-slate-500">Online_Payment Fees &amp; Dates</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  +{importPreview.onlinePaymentMatches.length}
                </div>
                <div className="text-[11px] text-slate-500">
                  {importPreview.skippedAlreadyNativePaid} already native
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-white p-3">
                <div className="text-[11px] font-medium text-slate-500">Replenishment Dates</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  +{importPreview.replenishmentMatches.length}
                </div>
                <div className="text-[11px] text-slate-500">
                  {importPreview.skippedAlreadyReplenished} already tagged
                </div>
              </div>
              <div className="rounded-md border border-slate-200 bg-white p-3">
                <div className="text-[11px] font-medium text-slate-500">GL_Tracker Milestones</div>
                <div className="mt-1 text-lg font-bold text-slate-900">
                  {importPreview.glTrackerRowsToImport.length}
                </div>
                <div className="text-[11px] text-slate-500">Deduplicated on commit</div>
              </div>
            </div>
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setImportPreview(null)}
                className="rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCommitImport}
                disabled={
                  importBusy ||
                  (importPreview.onlinePaymentMatches.length === 0 &&
                    importPreview.replenishmentMatches.length === 0 &&
                    importPreview.glTrackerRowsToImport.length === 0)
                }
                className="rounded-md bg-teal-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
              >
                Commit Non-Destructive Import
              </button>
            </div>
          </div>
        )}
      </div>
      )}
    </div>
  );
}
