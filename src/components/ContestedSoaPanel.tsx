import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Loader2,
  Search,
  ShieldAlert,
  X,
} from 'lucide-react';
import { BillingWorkspaceSnapshot, SoaRecord } from '../types/billing';
import {
  formatPesoDisplay,
  matchesAccountAwareQuery,
  parseMoneyNumber,
  sanitizeExternalUrl,
} from '../services/billingService';
import { formatDisplayDate } from '../utils/billingUi';

interface ContestedSoaDialogProps {
  soa: SoaRecord | null;
  saving: boolean;
  onClose: () => void;
  onConfirm: (soa: SoaRecord, reason: string) => Promise<void> | void;
}

export function ContestedSoaDialog({
  soa,
  saving,
  onClose,
  onConfirm,
}: ContestedSoaDialogProps) {
  const [reason, setReason] = useState(soa?.contestReason || '');
  const [error, setError] = useState<string | null>(null);

  if (!soa) return null;

  const isEditing = Boolean(soa.isContested);

  const handleSubmit = async () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      setError('Please enter the reason why this SOA is under contest.');
      return;
    }
    setError(null);
    await onConfirm(soa, trimmed);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-md rounded-xl bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-rose-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              {isEditing ? 'Update Contest Reason' : 'Mark SOA as Contested'}
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-3 p-4 text-xs">
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-amber-950">
            <div className="font-mono font-semibold">
              {soa.accountNo} · {soa.month} {soa.year}
            </div>
            <div className="mt-0.5 text-amber-800">
              {soa.payee || '—'} · {soa.developer || '—'} ·{' '}
              <span className="font-mono font-semibold">{formatPesoDisplay(soa.totalDue)}</span>
            </div>
            <p className="mt-1.5 text-[11px] text-amber-800">
              Contested SOAs are temporarily held out of RFP Creation, Online Payment queueing,
              and the Online Payment Desk until resolved.
            </p>
          </div>

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1 block font-medium text-slate-700">
              Contest Reason / Notes *
            </label>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g., Disputed meter reading / overbilling under utility investigation..."
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-xs text-slate-900 focus:border-rose-500 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isEditing ? 'Update Reason' : 'Mark Contested'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface ContestedSoasTabPanelProps {
  contestedSoas: SoaRecord[];
  snapshot?: BillingWorkspaceSnapshot | null;
  contextLabel: 'RFP Creation' | 'Online Creation';
  canContest?: boolean;
  busySoaId?: string | null;
  onResolve: (soa: SoaRecord) => Promise<void> | void;
  onEditReason: (soa: SoaRecord) => void;
}

export function ContestedSoasTabPanel({
  contestedSoas,
  snapshot,
  contextLabel,
  canContest = true,
  busySoaId,
  onResolve,
  onEditReason,
}: ContestedSoasTabPanelProps) {
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return contestedSoas
      .filter((s) => {
        if (!q) return true;
        return matchesAccountAwareQuery(
          [
            s.soaId,
            s.accountNo,
            s.payee,
            s.developer,
            s.site,
            s.month,
            s.year,
            s.contestReason,
            s.contestedBy,
          ].join(' '),
          s.accountNo,
          q,
          snapshot
        );
      })
      .sort((a, b) => (b.contestedDate || '').localeCompare(a.contestedDate || '') || b.rowIndex - a.rowIndex);
  }, [contestedSoas, search, snapshot]);

  const totalAmount = useMemo(
    () => filtered.reduce((sum, s) => sum + (parseMoneyNumber(s.totalDue) ?? 0), 0),
    [filtered]
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50/60 px-4 py-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <div>
            <h2 className="text-sm font-semibold text-rose-950">
              Contested SOAs ({filtered.length})
            </h2>
            <p className="text-xs text-rose-800">
              Temporarily held out of {contextLabel} and payment queues. Click{' '}
              <strong>Resolve</strong> when the contest is settled to return the SOA to the normal
              queue.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="text-right">
            <div className="text-[10.5px] font-medium uppercase tracking-wide text-rose-700">
              Held Amount
            </div>
            <div className="font-mono text-sm font-bold text-rose-950">
              {formatPesoDisplay(totalAmount)}
            </div>
          </div>

          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search contested SOAs..."
              className="w-52 rounded-md border border-rose-200 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-800 placeholder:text-slate-400 focus:border-rose-400 focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                aria-label="Clear search"
                title="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-rose-50 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50/70 p-10 text-center">
          <ShieldAlert className="mx-auto h-7 w-7 text-slate-400" />
          <p className="mt-2 text-sm font-medium text-slate-700">No Contested SOAs</p>
          <p className="mt-1 text-xs text-slate-500">
            SOAs tagged as Contested from SOA Directory, RFP Creation, or Online Creation will
            appear here.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <th className="px-3 py-2.5">Account / Period</th>
                <th className="px-3 py-2.5">Payee / Dev / Site</th>
                <th className="px-3 py-2.5">Pay Method</th>
                <th className="px-3 py-2.5 text-right">Total Due</th>
                <th className="px-3 py-2.5">Contest Reason</th>
                <th className="px-3 py-2.5">Contested On</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((s) => {
                const safeLink = sanitizeExternalUrl(s.link);
                const isBusy = busySoaId === (s.soaId || String(s.rowIndex));
                return (
                  <tr key={`${s.soaId}-${s.rowIndex}`} className="hover:bg-slate-50/80">
                    <td className="whitespace-nowrap px-3 py-2.5">
                      <div className="font-mono font-semibold text-slate-900">{s.accountNo}</div>
                      <div className="text-[11px] text-slate-500">
                        {s.month} {s.year} · {s.type}
                      </div>
                      {s.soaId && (
                        <div className="font-mono text-[10px] text-slate-400">{s.soaId}</div>
                      )}
                    </td>
                    <td className="max-w-[220px] px-3 py-2.5">
                      <div className="truncate font-medium text-slate-900" title={s.payee}>
                        {s.payee || '—'}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {s.developer || '—'} {s.site ? `· ${s.site}` : ''}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-700">
                      {s.recommendedPayType || 'Unassigned'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-mono font-semibold text-slate-900">
                      {formatPesoDisplay(s.totalDue)}
                    </td>
                    <td className="max-w-[260px] px-3 py-2.5 text-rose-900">
                      <div className="rounded bg-rose-50 px-2 py-1 text-[11.5px]">
                        {s.contestReason || 'No reason noted'}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-[11px] text-slate-600">
                      <div>{s.contestedDate ? formatDisplayDate(s.contestedDate) : '—'}</div>
                      {s.contestedBy && (
                        <div className="text-[10px] text-slate-400">by {s.contestedBy}</div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {safeLink && (
                          <a
                            href={safeLink}
                            target="_blank"
                            rel="noreferrer"
                            title="Open scanned bill"
                            className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                        {canContest && (
                          <>
                            <button
                              type="button"
                              onClick={() => onEditReason(s)}
                              disabled={isBusy}
                              title="Edit contest reason"
                              className="rounded border border-slate-200 p-1 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => void onResolve(s)}
                              disabled={isBusy}
                              className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              {isBusy ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <CheckCircle2 className="h-3 w-3" />
                              )}
                              Resolve
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
