import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileEdit,
  History,
  RefreshCw,
  Search,
  ShieldCheck,
  Undo2,
  UserCheck,
  X,
  XCircle,
} from 'lucide-react';
import {
  APPROVAL_REQUEST_TYPE_LABELS,
  ApprovalRequestRecord,
  ApprovalRequestType,
} from '../types/approval';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  approveAndExecuteRequest,
  fetchApprovalRequests,
  parseApprovalDiffs,
  resolveApprovalRequestStatus,
} from '../services/approvalService';
import {
  expandQueryWithEquivalentAccounts,
  getCachedBillingSnapshot,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { ToastBanner } from './ToastBanner';

interface ApprovalsViewProps {
  dbConfig: DatabaseConfig;
  currentUser: PortalUser;
  canApprove: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
}

type ApprovalsTab = 'pending' | 'mine' | 'history';

function formatTimestamp(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-PH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function getTypeBadgeClass(type: ApprovalRequestType): string {
  switch (type) {
    case 'RFP_CANCEL':
    case 'RFP_REMOVE_SOA':
      return 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200';
    case 'RFP_TRANSFER':
      return 'border-violet-200 bg-violet-50 text-violet-800 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-200';
    case 'RFP_ADD_SOA':
      return 'border-blue-200 bg-blue-50 text-blue-800 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-200';
    case 'RFP_EDIT_DATA':
    case 'SOA_EDIT':
    default:
      return 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200';
  }
}

function getStatusBadgeClass(status: string): string {
  switch (status) {
    case 'Approved':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200';
    case 'Rejected':
      return 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200';
    case 'Withdrawn':
      return 'border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300';
    default:
      return 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-200';
  }
}

export function ApprovalsView({
  dbConfig,
  currentUser,
  canApprove,
  onRequestConfirm,
}: ApprovalsViewProps) {
  const [requests, setRequests] = useState<ApprovalRequestRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<ApprovalsTab>(canApprove ? 'pending' : 'mine');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');
  const [remarksById, setRemarksById] = useState<Record<string, string>>({});

  const loadRequests = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchApprovalRequests(dbConfig);
      setRequests(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load approval requests.');
    } finally {
      setLoading(false);
    }
  }, [dbConfig]);

  useEffect(() => {
    loadRequests();
  }, [loadRequests]);

  const myUsernameLower = currentUser.username.trim().toLowerCase();

  const visibleBase = useMemo(() => {
    if (canApprove) return requests;
    return requests.filter((r) => r.requestedBy.trim().toLowerCase() === myUsernameLower);
  }, [requests, canApprove, myUsernameLower]);

  const counts = useMemo(() => {
    let pending = 0;
    let approved = 0;
    let rejected = 0;
    let myPending = 0;
    for (const r of visibleBase) {
      if (r.status === 'Pending') {
        pending += 1;
        if (r.requestedBy.trim().toLowerCase() === myUsernameLower) myPending += 1;
      } else if (r.status === 'Approved') {
        approved += 1;
      } else if (r.status === 'Rejected') {
        rejected += 1;
      }
    }
    return { pending, approved, rejected, myPending };
  }, [visibleBase, myUsernameLower]);

  const filteredRequests = useMemo(() => {
    const q = search.trim().toLowerCase();
    const expandedTerms = q
      ? expandQueryWithEquivalentAccounts(q, getCachedBillingSnapshot(dbConfig))
      : [];
    return visibleBase.filter((r) => {
      if (activeTab === 'pending' && r.status !== 'Pending') return false;
      if (activeTab === 'mine' && r.requestedBy.trim().toLowerCase() !== myUsernameLower) return false;
      if (activeTab === 'history' && r.status === 'Pending') return false;
      if (typeFilter !== 'ALL' && r.requestType !== typeFilter) return false;
      if (!q) return true;
      const hay = [
        r.approvalId,
        r.targetLabel,
        r.targetKey,
        r.summary,
        r.reason,
        r.requestedBy,
        r.requestedByName,
      ]
        .join(' ')
        .toLowerCase();
      return expandedTerms.some((term) => hay.includes(term));
    });
  }, [visibleBase, dbConfig, activeTab, typeFilter, search, myUsernameLower]);

  const handleApprove = (req: ApprovalRequestRecord) => {
    const remarks = (remarksById[req.approvalId] || '').trim();
    onRequestConfirm({
      title: `Approve & Execute ${APPROVAL_REQUEST_TYPE_LABELS[req.requestType] || req.requestType}?`,
      description: `Approving ${req.approvalId} (${req.targetLabel}) will immediately execute the requested change on the live operational sheet and record your approval in the Audit Log.`,
      confirmLabel: 'Approve & Execute',
      tone: 'primary',
      onConfirm: async () => {
        setBusyId(req.approvalId);
        setError(null);
        try {
          const res = await approveAndExecuteRequest(
            dbConfig,
            req,
            currentUser.username,
            remarks
          );
          setNotice(res.notice);
          await loadRequests();
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to approve and execute request.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleReject = (req: ApprovalRequestRecord) => {
    const remarks = (remarksById[req.approvalId] || '').trim();
    if (!remarks) {
      setError(`Please enter a brief rejection remark for ${req.approvalId} before rejecting.`);
      return;
    }
    onRequestConfirm({
      title: `Reject ${req.approvalId}?`,
      description: `Rejecting this ${APPROVAL_REQUEST_TYPE_LABELS[req.requestType] || req.requestType} request (${req.targetLabel}) will leave the live SOA / RFP record untouched.`,
      confirmLabel: 'Confirm Reject',
      tone: 'danger',
      onConfirm: async () => {
        setBusyId(req.approvalId);
        setError(null);
        try {
          await resolveApprovalRequestStatus(dbConfig, {
            approvalId: req.approvalId,
            status: 'Rejected',
            reviewedBy: currentUser.username,
            reviewerRemarks: remarks,
          });
          setNotice(`Rejected approval request ${req.approvalId}.`);
          await loadRequests();
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to reject request.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  const handleWithdraw = (req: ApprovalRequestRecord) => {
    onRequestConfirm({
      title: `Withdraw ${req.approvalId}?`,
      description: `Withdraw your pending ${APPROVAL_REQUEST_TYPE_LABELS[req.requestType] || req.requestType} request for ${req.targetLabel}?`,
      confirmLabel: 'Withdraw Request',
      tone: 'danger',
      onConfirm: async () => {
        setBusyId(req.approvalId);
        setError(null);
        try {
          await resolveApprovalRequestStatus(dbConfig, {
            approvalId: req.approvalId,
            status: 'Withdrawn',
            reviewedBy: currentUser.username,
            reviewerRemarks: 'Withdrawn by requester',
          });
          setNotice(`Withdrew approval request ${req.approvalId}.`);
          await loadRequests();
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to withdraw request.');
        } finally {
          setBusyId(null);
        }
      },
    });
  };

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-5 sm:px-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400" />
            <h1 className="text-xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
              Change Approvals Queue
            </h1>
            {counts.pending > 0 && (
              <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-bold text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                {counts.pending} Pending
              </span>
            )}
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {canApprove
              ? 'Review pending RFP Edit, RFP Cancel/Transfer, and SOA Edit requests. Approving executes the change live against the latest sheet state.'
              : 'Track the status of your submitted SOA Edit and RFP Edit/Cancel approval requests.'}
          </p>
        </div>

        <button
          type="button"
          onClick={loadRequests}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <ToastBanner message={notice} onDismiss={() => setNotice(null)} />
      {error && (
        <div className="flex items-start justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="text-rose-500 hover:text-rose-700"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-amber-200/80 bg-amber-50/50 p-3.5 dark:border-amber-900/50 dark:bg-amber-950/20">
          <div className="flex items-center justify-between text-xs font-semibold text-amber-800 dark:text-amber-300">
            <span>Pending Review</span>
            <Clock className="h-4 w-4" />
          </div>
          <div className="mt-1 text-2xl font-bold text-amber-900 dark:text-amber-100">
            {counts.pending}
          </div>
        </div>
        <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3.5 dark:border-emerald-900/50 dark:bg-emerald-950/20">
          <div className="flex items-center justify-between text-xs font-semibold text-emerald-800 dark:text-emerald-300">
            <span>Approved</span>
            <CheckCircle2 className="h-4 w-4" />
          </div>
          <div className="mt-1 text-2xl font-bold text-emerald-900 dark:text-emerald-100">
            {counts.approved}
          </div>
        </div>
        <div className="rounded-xl border border-rose-200/80 bg-rose-50/50 p-3.5 dark:border-rose-900/50 dark:bg-rose-950/20">
          <div className="flex items-center justify-between text-xs font-semibold text-rose-800 dark:text-rose-300">
            <span>Rejected</span>
            <XCircle className="h-4 w-4" />
          </div>
          <div className="mt-1 text-2xl font-bold text-rose-900 dark:text-rose-100">
            {counts.rejected}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-600 dark:text-slate-400">
            <span>My Pending</span>
            <UserCheck className="h-4 w-4" />
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-900 dark:text-slate-100">
            {counts.myPending}
          </div>
        </div>
      </div>

      {/* Tabs + Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center gap-1.5">
          {canApprove && (
            <button
              type="button"
              onClick={() => setActiveTab('pending')}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'pending'
                  ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                  : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
              }`}
            >
              <Clock className="h-3.5 w-3.5" />
              Pending Queue ({counts.pending})
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('mine')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'mine'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <FileEdit className="h-3.5 w-3.5" />
            My Requests
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              activeTab === 'history'
                ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <History className="h-3.5 w-3.5" />
            Resolved History
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Request Types</option>
            <option value="SOA_EDIT">SOA Edit</option>
            <option value="RFP_EDIT_DATA">RFP Edit Details</option>
            <option value="RFP_ADD_SOA">RFP Add SOA</option>
            <option value="RFP_REMOVE_SOA">RFP Remove SOA</option>
            <option value="RFP_CANCEL">RFP Cancellation</option>
            <option value="RFP_TRANSFER">RFP Transfer</option>
          </select>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search ID, RFP, SOA, user..."
              className="w-56 rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-800 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                title="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Request Cards */}
      {loading && requests.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
          Loading approval requests…
        </div>
      ) : filteredRequests.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
          <CheckCircle2 className="mx-auto h-8 w-8 text-emerald-500/70" />
          <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            {activeTab === 'pending'
              ? 'No pending approval requests.'
              : 'No matching approval requests found.'}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Requests submitted by users without direct edit/cancel bypass will appear here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredRequests.map((req) => {
            const diffs = parseApprovalDiffs(req.diffJson);
            const isOwnRequest = req.requestedBy.trim().toLowerCase() === myUsernameLower;
            const isPending = req.status === 'Pending';
            const isBusy = busyId === req.approvalId;

            return (
              <div
                key={req.approvalId}
                className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900"
              >
                {/* Card Header */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-3 dark:border-slate-800 dark:bg-slate-800/40">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-slate-700 dark:text-slate-200">
                      {req.approvalId}
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${getTypeBadgeClass(
                        req.requestType
                      )}`}
                    >
                      {APPROVAL_REQUEST_TYPE_LABELS[req.requestType] || req.requestType}
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold ${getStatusBadgeClass(
                        req.status
                      )}`}
                    >
                      {req.status}
                    </span>
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {req.targetLabel}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Requested by{' '}
                    <span className="font-semibold text-slate-700 dark:text-slate-200">
                      {req.requestedByName || req.requestedBy}
                    </span>{' '}
                    · {formatTimestamp(req.requestedAt)}
                  </div>
                </div>

                {/* Card Body */}
                <div className="space-y-3 p-4">
                  <div className="text-sm font-medium text-slate-800 dark:text-slate-100">
                    {req.summary}
                  </div>

                  {req.reason && (
                    <div className="flex items-start gap-2 rounded-lg border border-amber-200/70 bg-amber-50/50 px-3 py-2 text-xs text-amber-950 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-100">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                      <div>
                        <span className="font-semibold">Reason: </span>
                        {req.reason}
                      </div>
                    </div>
                  )}

                  {/* Before -> After Diff Table */}
                  {diffs.length > 0 && (
                    <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
                            <th className="px-3 py-1.5">Field / Line</th>
                            <th className="px-3 py-1.5">Before</th>
                            <th className="w-6 px-1 py-1.5 text-center" />
                            <th className="px-3 py-1.5">Proposed After</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                          {diffs.map((d, idx) => (
                            <tr key={`${req.approvalId}-diff-${idx}`}>
                              <td className="px-3 py-1.5 font-semibold text-slate-700 dark:text-slate-200">
                                {d.field}
                              </td>
                              <td className="px-3 py-1.5 text-slate-500 line-through decoration-rose-400/70 dark:text-slate-400">
                                {d.before || '—'}
                              </td>
                              <td className="px-1 py-1.5 text-center text-slate-400">
                                <ArrowRight className="inline h-3 w-3" />
                              </td>
                              <td className="px-3 py-1.5 font-semibold text-emerald-700 dark:text-emerald-300">
                                {d.after || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Review Action Bar OR Resolution Footer */}
                  {isPending ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      {canApprove ? (
                        <div className="flex flex-1 flex-wrap items-center gap-2">
                          <input
                            type="text"
                            value={remarksById[req.approvalId] || ''}
                            onChange={(e) =>
                              setRemarksById((prev) => ({
                                ...prev,
                                [req.approvalId]: e.target.value,
                              }))
                            }
                            placeholder="Optional approval note (required if rejecting)..."
                            className="min-w-[220px] flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-800 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                          />
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleApprove(req)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm transition hover:bg-emerald-700 disabled:opacity-50"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            {isBusy ? 'Executing…' : 'Approve & Execute'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleReject(req)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200 dark:hover:bg-rose-900/60"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            Reject
                          </button>
                        </div>
                      ) : (
                        <span className="text-xs italic text-amber-700 dark:text-amber-300">
                          Awaiting review from an authorized Approver…
                        </span>
                      )}

                      {isOwnRequest && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleWithdraw(req)}
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-100 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                        >
                          <Undo2 className="h-3.5 w-3.5" />
                          Withdraw
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2 text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <span>
                        {req.status} by{' '}
                        <strong className="text-slate-700 dark:text-slate-200">
                          {req.reviewedBy || '—'}
                        </strong>{' '}
                        · {formatTimestamp(req.reviewedAt)}
                      </span>
                      {req.reviewerRemarks && (
                        <span className="italic text-slate-600 dark:text-slate-300">
                          “{req.reviewerRemarks}”
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
