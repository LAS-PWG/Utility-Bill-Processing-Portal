import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import {
  PrfOutboundSyncStatus,
  evaluateTwoLevelRfpVerification,
  fetchBillingWorkspaceSnapshot,
  fetchPrfInboundBridge,
  formatPesoDisplay,
  getLastPrfOutboundSyncStatus,
  getPrfOutboundExcludeMigratedPref,
  setPrfOutboundExcludeMigratedPref,
  subscribePrfOutboundExcludeMigratedPref,
  subscribePrfOutboundSyncStatus,
  syncPrfOutboundFeed,
  upsertOnlineReplenishment,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  BillingWorkspaceSnapshot,
  PrfInboundBridgeSnapshot,
  TwoLevelRfpCheckResult,
} from '../types/billing';
import { PortalUser } from '../types/portal';
import { formatDisplayDate } from '../utils/billingUi';

interface OnlineReplenishmentPanelProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  snapshot: BillingWorkspaceSnapshot;
  canTag?: boolean;
  onRefreshSnapshot: () => Promise<void>;
}

export function OnlineReplenishmentPanel({
  currentUser,
  dbConfig,
  snapshot,
  canTag = true,
  onRefreshSnapshot,
}: OnlineReplenishmentPanelProps) {
  const [inbound, setInbound] = useState<PrfInboundBridgeSnapshot | null>(null);
  const [isLoadingInbound, setIsLoadingInbound] = useState(false);
  const [isSyncingOutbound, setIsSyncingOutbound] = useState(false);
  const [excludeMigratedOutbound, setExcludeMigratedOutbound] = useState<boolean>(() =>
    getPrfOutboundExcludeMigratedPref()
  );
  const [outboundSyncStatus, setOutboundSyncStatus] = useState<PrfOutboundSyncStatus>(() =>
    getLastPrfOutboundSyncStatus()
  );
  const [isSavingKey, setIsSavingKey] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set());
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'replenished' | 'alerts'>('all');
  const [banner, setBanner] = useState<{ tone: 'success' | 'warning' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const unsubPref = subscribePrfOutboundExcludeMigratedPref(setExcludeMigratedOutbound);
    const unsubStatus = subscribePrfOutboundSyncStatus(setOutboundSyncStatus);
    return () => {
      unsubPref();
      unsubStatus();
    };
  }, []);

  // Filter online-liquidation RFPs (including cancelled ones so unwind alerts are visible!)
  const onlineRfpGroups = useMemo(
    () =>
      (snapshot.rfpGroups || []).filter(
        (g) => g.isOnlineLiquidation || g.rows.some((r) => /online|prf/i.test(r.payType || ''))
      ),
    [snapshot.rfpGroups]
  );

  const evaluations = useMemo<TwoLevelRfpCheckResult[]>(
    () =>
      onlineRfpGroups.map((group) =>
        evaluateTwoLevelRfpVerification(group, snapshot, inbound)
      ),
    [onlineRfpGroups, snapshot, inbound]
  );

  const filteredEvaluations = useMemo(() => {
    return evaluations.filter((ev) => {
      if (statusFilter === 'pending') {
        return ev.effectiveReplenishmentStatus === 'For Replenishment';
      }
      if (statusFilter === 'replenished') {
        return ev.effectiveReplenishmentStatus === 'Replenished';
      }
      if (statusFilter === 'alerts') {
        return (
          ev.checkStatus === 'VARIANCE' ||
          ev.checkStatus === 'UNPAID_LINE' ||
          ev.effectiveReplenishmentStatus === 'Alert (Cancelled After Replenished)'
        );
      }
      return true;
    });
  }, [evaluations, statusFilter]);

  const handleLoadPrfInbound = async () => {
    setIsLoadingInbound(true);
    setBanner(null);
    try {
      const res = await fetchPrfInboundBridge(dbConfig);
      setInbound(res);
      setBanner({
        tone: 'success',
        text: `Loaded PRF Schedule (read-only): ${res.counts.paidOnlineCount} paid rows & ${res.counts.replenishedCount} replenished RFPs.`,
      });
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to read PRF Schedule (requires Code.gs v2.9.0+).',
      });
    } finally {
      setIsLoadingInbound(false);
    }
  };

  const handleSyncOutbound = async (overrideExcludeMigrated?: boolean) => {
    const effectiveExclude =
      overrideExcludeMigrated !== undefined ? overrideExcludeMigrated : excludeMigratedOutbound;
    if (overrideExcludeMigrated !== undefined) {
      setExcludeMigratedOutbound(overrideExcludeMigrated);
      setPrfOutboundExcludeMigratedPref(overrideExcludeMigrated);
    }
    setIsSyncingOutbound(true);
    setBanner(null);
    try {
      const fresh = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, {
        forceRefresh: true,
      });
      const res = await syncPrfOutboundFeed(
        dbConfig,
        fresh,
        {
          username: currentUser.username,
          role: currentUser.accessLevel,
        },
        { excludeMigratedToLive: effectiveExclude, trigger: 'manual' }
      );
      if (res.rowCount === 0 && res.excludedMigratedCount > 0) {
        setBanner({
          tone: 'warning',
          text: `Wrote 0 rows to ${res.sheetName} because all ${res.excludedMigratedCount} active row(s) are promoted 2026 bills excluded by "Fresh 2027 Only (No Overlap)". Uncheck it to include them.`,
        });
      } else {
        const excludedNote =
          res.excludedMigratedCount > 0
            ? ` · ${res.excludedMigratedCount} promoted 2026 row(s) excluded to prevent overlap with POWER WATER BILLS`
            : '';
        setBanner({
          tone: 'success',
          text: `Updated ${res.sheetName} (${res.rowCount} rows${excludedNote}) so PRF Schedule self-updates via IMPORTRANGE.`,
        });
      }
      await onRefreshSnapshot();
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to sync PRF_Outbound_Feed.',
      });
    } finally {
      setIsSyncingOutbound(false);
    }
  };

  const handleSaveReplenishmentRow = async (
    ev: TwoLevelRfpCheckResult,
    nextStatus: TwoLevelRfpCheckResult['effectiveReplenishmentStatus'],
    dateReplenished: string,
    sourceLabel: string
  ) => {
    setIsSavingKey(ev.rfpKey);
    setBanner(null);
    try {
      await upsertOnlineReplenishment(
        dbConfig,
        [
          {
            RfpKey: ev.rfpKey,
            Developer: ev.developer,
            'RFP No': ev.rfpNo,
            'RFP Date': ev.rfpDate,
            AccountCount: ev.lines.length,
            CoveredLines: ev.lines.map((l) => l.helperKey).join('|'),
            RfpTotalAmount: ev.rfpTotalAmount.toFixed(2),
            OnlinePaidPrincipal: ev.onlinePaidPrincipal.toFixed(2),
            OnlinePaidFees: ev.onlinePaidFees.toFixed(2),
            VarianceAmount: ev.varianceAmount.toFixed(2),
            CheckStatus: ev.checkStatus,
            ReplenishmentStatus: nextStatus,
            DateReplenished: dateReplenished,
            ExpectedDate: ev.effectiveExpectedDate,
            SyncSource: sourceLabel,
            Remarks: ev.externalLiquidation?.remarks || ev.portalReplenishment?.remarks || '',
          },
        ],
        { username: currentUser.username, role: currentUser.accessLevel }
      );
      setBanner({
        tone: 'success',
        text: `Saved ${ev.rfpKey} as ${nextStatus} in Online_Replenishment.`,
      });
      await onRefreshSnapshot();
    } catch (err) {
      setBanner({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save Online_Replenishment.',
      });
    } finally {
      setIsSavingKey(null);
    }
  };

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900">
            Online Replenishment (`Liquidation`) &amp; Two-Level RFP Verification
          </h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Keyed by <code className="font-mono">Developer-RFPNo</code> · Verifies every{' '}
            <strong>Account + Billing Month/Year</strong> was paid online AND checks{' '}
            <strong>Principal + Tx/Transfer Fees</strong> vs. RFP Total. Replenishment is tracked independently of CV release.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleLoadPrfInbound()}
            disabled={isLoadingInbound}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoadingInbound ? 'animate-spin' : ''}`} />
            {inbound ? 'Refresh PRF Schedule (Read-Only)' : 'Pull PRF Schedule (Read-Only)'}
          </button>
          {canTag && (
            <>
              <label
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 cursor-pointer select-none"
                title="Keep checked during parallel cutover so promoted 2026 rows stay solely in POWER WATER BILLS and never duplicate in PRF Schedule VSTACK. Applies to both manual & auto sync."
              >
                <input
                  type="checkbox"
                  checked={excludeMigratedOutbound}
                  onChange={(e) => {
                    const nextVal = e.target.checked;
                    setExcludeMigratedOutbound(nextVal);
                    setPrfOutboundExcludeMigratedPref(nextVal);
                  }}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                Fresh 2027 Only (No Overlap)
              </label>
              <button
                type="button"
                onClick={() => void handleSyncOutbound()}
                disabled={isSyncingOutbound}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <ArrowRightLeft className={`h-3.5 w-3.5 ${isSyncingOutbound || outboundSyncStatus.state === 'syncing' ? 'animate-spin' : ''}`} />
                {isSyncingOutbound || outboundSyncStatus.state === 'syncing'
                  ? 'Syncing PRF_Outbound_Feed…'
                  : 'Sync PRF_Outbound_Feed'}
              </button>
            </>
          )}
        </div>
      </div>

      {banner && (
        <div
          className={`rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
            banner.tone === 'error'
              ? 'border-red-200 bg-red-50 text-red-700'
              : banner.tone === 'warning'
              ? 'border-amber-200 bg-amber-50 text-amber-900'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {banner.tone === 'error' || banner.tone === 'warning' ? (
              <AlertTriangle className="h-4 w-4 shrink-0" />
            ) : (
              <CheckCircle2 className="h-4 w-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
          {banner.tone === 'warning' && canTag && (
            <button
              type="button"
              onClick={() => void handleSyncOutbound(false)}
              disabled={isSyncingOutbound}
              className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
            >
              Include Promoted &amp; Sync Now
            </button>
          )}
        </div>
      )}

      {!banner &&
        (outboundSyncStatus.state === 'error' || outboundSyncStatus.state === 'warning') && (
          <div
            className={`rounded-lg border px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
              outboundSyncStatus.state === 'error'
                ? 'border-red-200 bg-red-50 text-red-700'
                : 'border-amber-200 bg-amber-50 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>
                <strong>PRF_Outbound_Feed:</strong> {outboundSyncStatus.message}
              </span>
            </div>
            {canTag && (
              <div className="flex items-center gap-2">
                {outboundSyncStatus.state === 'warning' &&
                  outboundSyncStatus.excludedMigratedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => void handleSyncOutbound(false)}
                      disabled={isSyncingOutbound}
                      className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                    >
                      Include Promoted &amp; Sync Now
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => void handleSyncOutbound()}
                  disabled={isSyncingOutbound}
                  className="rounded border border-current/25 bg-white px-2.5 py-1 text-[11px] font-semibold hover:bg-white/80 disabled:opacity-50"
                >
                  Retry Outbound Sync
                </button>
              </div>
            )}
          </div>
        )}

      {/* Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {(
          [
            { key: 'all', label: `All Online RFPs (${evaluations.length})` },
            {
              key: 'pending',
              label: `For Replenishment (${
                evaluations.filter((e) => e.effectiveReplenishmentStatus === 'For Replenishment').length
              })`,
            },
            {
              key: 'replenished',
              label: `Replenished (${
                evaluations.filter((e) => e.effectiveReplenishmentStatus === 'Replenished').length
              })`,
            },
            {
              key: 'alerts',
              label: `Variances / Unpaid Lines (${
                evaluations.filter(
                  (e) =>
                    e.checkStatus === 'VARIANCE' ||
                    e.checkStatus === 'UNPAID_LINE' ||
                    e.effectiveReplenishmentStatus === 'Alert (Cancelled After Replenished)'
                ).length
              })`,
            },
          ] as const
        ).map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setStatusFilter(tab.key)}
            className={`rounded-full border px-3 py-1 text-[11px] font-medium transition-colors ${
              statusFilter === tab.key
                ? 'border-blue-600 bg-blue-50 text-blue-700'
                : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Verification Table */}
      <div className="overflow-auto rounded-lg border border-slate-200">
        {filteredEvaluations.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            No online-payment RFPs match this filter yet.
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 border-b border-slate-200">
              <tr>
                <th className="w-8 px-2 py-2" />
                <th className="px-3 py-2">Developer-RFPNo</th>
                <th className="px-3 py-2 text-right">RFP Total</th>
                <th className="px-3 py-2 text-right">Online Paid (Principal + Fees)</th>
                <th className="px-3 py-2">2-Level Check</th>
                <th className="px-3 py-2">CV Status</th>
                <th className="px-3 py-2">Replenishment</th>
                <th className="px-3 py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredEvaluations.map((ev) => {
                const isExpanded = expandedKeys.has(ev.rfpKey);
                const todayIso = new Date().toISOString().slice(0, 10);
                return (
                  <>
                    <tr key={ev.rfpKey} className="hover:bg-slate-50">
                      <td className="px-2 py-2 text-center">
                        <button
                          type="button"
                          onClick={() => toggleExpand(ev.rfpKey)}
                          className="rounded p-0.5 text-slate-500 hover:bg-slate-200"
                          title="Inspect Account + Month line breakdown"
                        >
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-mono font-bold text-slate-900">{ev.rfpKey}</div>
                        <div className="text-[10.5px] text-slate-500">
                          {ev.lines.length} line{ev.lines.length === 1 ? '' : 's'} ·{' '}
                          {formatDisplayDate(ev.rfpDate) || ev.rfpDate || '—'}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {formatPesoDisplay(ev.rfpTotalAmount.toFixed(2))}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {inbound ? (
                          <div>
                            <div className="font-semibold text-slate-900">
                              {formatPesoDisplay((ev.onlinePaidPrincipal + ev.onlinePaidFees).toFixed(2))}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              Prin: {formatPesoDisplay(ev.onlinePaidPrincipal.toFixed(2))}
                              {ev.onlinePaidFees > 0
                                ? ` + Fees: ${formatPesoDisplay(ev.onlinePaidFees.toFixed(2))}`
                                : ''}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11px] text-slate-400">Pull PRF to verify</span>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {!inbound ? (
                          <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-500">
                            Not Checked
                          </span>
                        ) : ev.checkStatus === 'VERIFIED' ? (
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                            <ShieldCheck className="h-3 w-3" />
                            Verified (₱0.00)
                          </span>
                        ) : ev.checkStatus === 'UNPAID_LINE' ? (
                          <span className="rounded border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800">
                            {ev.unpaidLinesCount} Unpaid Line{ev.unpaidLinesCount === 1 ? '' : 's'}
                          </span>
                        ) : ev.checkStatus === 'CANCELLED' ? (
                          <span className="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-700">
                            RFP Cancelled
                          </span>
                        ) : (
                          <span className="rounded border border-red-200 bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-700">
                            Var: {formatPesoDisplay(ev.varianceAmount.toFixed(2))}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {ev.cvReleased ? (
                          <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                            CV Released {ev.cvNo ? `(${ev.cvNo})` : ''}
                          </span>
                        ) : (
                          <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] text-slate-600">
                            Awaiting CV
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span
                          className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            ev.effectiveReplenishmentStatus === 'Replenished'
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : ev.effectiveReplenishmentStatus === 'Alert (Cancelled After Replenished)'
                              ? 'border-red-300 bg-red-100 text-red-800'
                              : ev.effectiveReplenishmentStatus === 'Cancelled (RFP Voided)'
                              ? 'border-slate-200 bg-slate-100 text-slate-500'
                              : 'border-amber-200 bg-amber-50 text-amber-800'
                          }`}
                        >
                          {ev.effectiveReplenishmentStatus}
                        </span>
                        {ev.effectiveDateReplenished && (
                          <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                            {formatDisplayDate(ev.effectiveDateReplenished) || ev.effectiveDateReplenished}
                          </div>
                        )}
                        {ev.portalReplenishment?.syncSource && (
                          <div className="mt-0.5 text-[10px] text-slate-500">
                            by {ev.portalReplenishment.syncSource}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        {!canTag ? (
                          <span className="text-[11px] text-slate-400">View only</span>
                        ) : ev.isCancelled ? (
                          <button
                            type="button"
                            disabled={isSavingKey === ev.rfpKey}
                            onClick={() =>
                              void handleSaveReplenishmentRow(
                                ev,
                                ev.effectiveReplenishmentStatus,
                                ev.effectiveDateReplenished,
                                'Portal (RFP Cancel Unwind)'
                              )
                            }
                            className="rounded border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100"
                          >
                            Log Cancel Unwind
                          </button>
                        ) : ev.effectiveReplenishmentStatus === 'Replenished' ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={isSavingKey === ev.rfpKey}
                              onClick={() =>
                                void handleSaveReplenishmentRow(
                                  ev,
                                  'Replenished',
                                  ev.effectiveDateReplenished || todayIso,
                                  ev.externalLiquidation?.dateReceived ? 'PRF Schedule (Read-Only)' : 'Portal'
                                )
                              }
                              className="rounded border border-emerald-200 bg-emerald-50 px-2 py-1 text-[11px] font-medium text-emerald-800 hover:bg-emerald-100"
                            >
                              Save Sync
                            </button>
                            <button
                              type="button"
                              disabled={isSavingKey === ev.rfpKey}
                              onClick={() => {
                                if (
                                  window.confirm(
                                    `Revert ${ev.rfpKey} back to "For Replenishment" and clear Date Replenished?`
                                  )
                                ) {
                                  void handleSaveReplenishmentRow(
                                    ev,
                                    'For Replenishment',
                                    '',
                                    'Portal (Reverted)'
                                  );
                                }
                              }}
                              className="rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-700 hover:bg-rose-100"
                              title="Untag Replenished and revert to For Replenishment"
                            >
                              Untag
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={isSavingKey === ev.rfpKey}
                            onClick={() =>
                              void handleSaveReplenishmentRow(ev, 'Replenished', todayIso, 'Portal')
                            }
                            className="rounded bg-blue-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                          >
                            Tag Replenished
                          </button>
                        )}
                      </td>
                    </tr>

                    {/* Expanded Line-Level Account + Month Verification Breakdown */}
                    {isExpanded && (
                      <tr key={`${ev.rfpKey}-detail`} className="bg-slate-50/80">
                        <td colSpan={8} className="px-6 py-3">
                          <div className="text-[11px] font-semibold text-slate-700 mb-1.5">
                            Level 1 Line-by-Line Verification (`Month_Year_AccountNo`)
                          </div>
                          <table className="w-full border-collapse text-[11px] bg-white rounded border border-slate-200">
                            <thead className="bg-slate-100 text-slate-600">
                              <tr>
                                <th className="px-2.5 py-1.5">Account + Period (`Helper`)</th>
                                <th className="px-2.5 py-1.5 text-right">RFP Amount</th>
                                <th className="px-2.5 py-1.5 text-right">Paid Principal</th>
                                <th className="px-2.5 py-1.5 text-right">Tx + Transfer Fees</th>
                                <th className="px-2.5 py-1.5">Paid Date / Channel / Source</th>
                                <th className="px-2.5 py-1.5">Line Match</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {ev.lines.map((ln, idx) => (
                                <tr key={`${ln.helperKey}-${idx}`}>
                                  <td className="px-2.5 py-1.5 font-mono font-medium text-slate-900">
                                    {ln.helperKey}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">
                                    {formatPesoDisplay(ln.rfpAmount.toFixed(2))}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">
                                    {ln.matchedPaidRow
                                      ? formatPesoDisplay(ln.onlinePaidPrincipal.toFixed(2))
                                      : '—'}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-right font-mono tabular-nums">
                                    {ln.onlinePaidFees > 0
                                      ? formatPesoDisplay(ln.onlinePaidFees.toFixed(2))
                                      : '—'}
                                  </td>
                                  <td className="px-2.5 py-1.5 text-slate-600">
                                    {ln.matchedPaidRow ? (
                                      <span>
                                        {ln.matchedPaidRow.paymentDate || 'Unpaid'}
                                        {ln.matchedPaidRow.channel ? ` · ${ln.matchedPaidRow.channel}` : ''}
                                        {ln.matchedPaidRow.sourceFund ? ` (${ln.matchedPaidRow.sourceFund})` : ''}
                                      </span>
                                    ) : (
                                      <span className="text-slate-400">Not found in PRF To Pay V2</span>
                                    )}
                                  </td>
                                  <td className="px-2.5 py-1.5">
                                    {ln.isPaidOnline ? (
                                      Math.abs(ln.lineVariance) < 0.01 ? (
                                        <span className="font-semibold text-emerald-700">Matched</span>
                                      ) : (
                                        <span className="font-semibold text-amber-700">
                                          Paid (Var {formatPesoDisplay(ln.lineVariance.toFixed(2))})
                                        </span>
                                      )
                                    ) : (
                                      <span className="font-semibold text-red-700">Not Paid Online</span>
                                    )}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
