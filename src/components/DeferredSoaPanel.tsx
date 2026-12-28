import { useEffect, useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  Loader2,
  Lock,
  Search,
  Unlock,
  X,
} from 'lucide-react';
import { BillingWorkspaceSnapshot, SoaRecord } from '../types/billing';
import {
  estimateNextCycleDeferDate,
  formatPesoDisplay,
  matchesAccountAwareQuery,
  parseMoneyNumber,
  sanitizeExternalUrl,
} from '../services/billingService';
import { formatDisplayDate } from '../utils/billingUi';

const DEFAULT_DEFER_REASON = 'Low amount vs online transaction fee — hold for next cycle consolidation';

interface DeferredSoaDialogProps {
  soa: SoaRecord | null;
  saving: boolean;
  onClose: () => void;
  onConfirm: (soa: SoaRecord, deferUntilDate: string, reason: string) => Promise<void> | void;
}

export function DeferredSoaDialog({
  soa,
  saving,
  onClose,
  onConfirm,
}: DeferredSoaDialogProps) {
  const [deferUntilDate, setDeferUntilDate] = useState('');
  const [reason, setReason] = useState(DEFAULT_DEFER_REASON);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!soa) return;
    setDeferUntilDate(
      soa.deferUntilDate || estimateNextCycleDeferDate(soa.to, soa.dueDate)
    );
    setReason(soa.deferReason || DEFAULT_DEFER_REASON);
    setError(null);
  }, [soa]);

  if (!soa) return null;

  const isEditing = Boolean(soa.isDeferred);

  const handleSubmit = async () => {
    const trimmedDate = deferUntilDate.trim();
    const trimmedReason = reason.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
      setError('Please pick a valid estimated next-cycle maturity date.');
      return;
    }
    if (!trimmedReason) {
      setError('Please provide a brief reason for deferring this Online SOA.');
      return;
    }
    setError(null);
    await onConfirm(soa, trimmedDate, trimmedReason);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-amber-600" />
            <h3 className="text-sm font-semibold text-slate-900">
              {isEditing ? 'Update Deferred (Next Cycle) Hold' : 'Defer Online SOA to Next Cycle'}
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
              Held out of <strong>Online Pay</strong> &amp; <strong>Online Payment Desk</strong> so it
              cannot be paid separately. Automatically returns when{' '}
              <strong>the next bill is filed in Bill Intake</strong> OR when the{' '}
              <strong>maturity date is reached</strong> (whichever comes first) for single-fee
              consolidation.
            </p>
          </div>

          {error && (
            <div className="rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
              {error}
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Estimated Next Cycle Maturity Date *
            </label>
            <input
              type="date"
              value={deferUntilDate}
              onChange={(e) => setDeferUntilDate(e.target.value)}
              disabled={saving}
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
            <p className="mt-1 text-[10.5px] text-slate-500">
              Auto-estimated from billing cycle end (+30d) or due date (+28d). Early manual release
              before maturity requires Admin Override.
            </p>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-600">
              Defer Reason *
            </label>
            <textarea
              rows={2}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              disabled={saving}
              placeholder="e.g., Low amount vs online transaction fee — hold for next cycle consolidation"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 rounded-b-xl">
          <button
            type="button"
            onClick={onClose}
            disabled={saving}
            className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void handleSubmit()}
            disabled={saving}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {isEditing ? 'Save Hold Update' : 'Defer to Next Cycle'}
          </button>
        </div>
      </div>
    </div>
  );
}

interface DeferredSoaPanelProps {
  deferredSoas: SoaRecord[];
  snapshot?: BillingWorkspaceSnapshot | null;
  canDeferManage: boolean;
  canDeferOverride: boolean;
  busySoaKey: string | null;
  onEditDefer: (soa: SoaRecord) => void;
  onReleaseDefer: (soa: SoaRecord) => void;
}

export function DeferredSoaPanel({
  deferredSoas,
  snapshot,
  canDeferManage,
  canDeferOverride,
  busySoaKey,
  onEditDefer,
  onReleaseDefer,
}: DeferredSoaPanelProps) {
  const [search, setSearch] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = !q
      ? deferredSoas
      : deferredSoas.filter((s) =>
          matchesAccountAwareQuery(
            [
              s.soaId || '',
              s.accountNo || '',
              s.payee || '',
              s.developer || '',
              s.month || '',
              s.year || '',
              s.deferReason || '',
            ].join(' '),
            s.accountNo,
            q,
            snapshot
          )
        );
    // Show matured rows first, then soonest maturity date
    return [...list].sort((a, b) => {
      if (Boolean(a.isDeferredMatured) !== Boolean(b.isDeferredMatured)) {
        return a.isDeferredMatured ? -1 : 1;
      }
      return (a.deferUntilDate || '9999-12-31').localeCompare(b.deferUntilDate || '9999-12-31');
    });
  }, [deferredSoas, search, snapshot]);

  const totalAmount = useMemo(
    () =>
      filtered.reduce((sum, s) => {
        const n = parseMoneyNumber(s.totalDue);
        return sum + (n !== null && Number.isFinite(n) ? n : 0);
      }, 0),
    [filtered]
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs">
        <div className="flex items-start gap-2.5">
          <CalendarClock className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
          <div>
            <div className="font-semibold text-amber-950">
              Deferred Online SOAs — Held Until Next Cycle ({filtered.length} ·{' '}
              <span className="font-mono tabular-nums">{formatPesoDisplay(totalAmount)}</span>)
            </div>
            <p className="mt-0.5 text-[11px] text-amber-800">
              Held out of <strong>Online Pay</strong> &amp; <strong>Online Payment Desk</strong> to
              avoid paying small bills with disproportionate online fees. Automatically releases when
              the <strong>next bill is filed in Bill Intake</strong> or on the{' '}
              <strong>Maturity Date</strong>. Early release requires <strong>Admin Override</strong>.
            </p>
          </div>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search deferred SOAs..."
            className="w-full rounded-lg border border-slate-300 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-900"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
          <CheckCircle2 className="h-7 w-7 text-emerald-600" />
          <p className="mt-2 text-xs font-semibold text-slate-800">
            No Online SOAs are currently deferred to next cycle.
          </p>
          <p className="mt-1 text-[11px] text-slate-500">
            Use the <strong>Defer</strong> action on any small-amount Online SOA to hold it for
            next-cycle consolidation.
          </p>
        </div>
      ) : (
        <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
          {filtered.map((soa) => {
            const key = soa.soaId || `row-${soa.rowIndex}`;
            const isBusy = busySoaKey === key;
            const safeLink = sanitizeExternalUrl(soa.link);
            const isMatured = Boolean(soa.isDeferredMatured);
            const canReleaseNow = isMatured ? canDeferManage || canDeferOverride : canDeferOverride;

            return (
              <div
                key={key}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs hover:bg-slate-50/70"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                        isMatured
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      <Clock className="h-3 w-3" />
                      {isMatured ? 'Matured · Ready' : 'Deferred · Next Cycle'}
                    </span>
                    <span className="font-mono font-bold text-slate-900">{soa.accountNo}</span>
                    <span className="text-slate-600">
                      {soa.month} {soa.year}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {soa.soaId || `Row #${soa.rowIndex}`}
                    </span>
                    {safeLink && (
                      <a
                        href={safeLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 text-[11px] font-medium text-blue-700 hover:underline"
                      >
                        Bill
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                    <span className="font-medium text-slate-800">{soa.payee || '—'}</span>
                    <span>{soa.developer || '—'}</span>
                    <span>
                      Maturity:{' '}
                      <strong className="font-mono text-slate-800">
                        {soa.deferUntilDate ? formatDisplayDate(soa.deferUntilDate) : 'Next Bill'}
                      </strong>
                    </span>
                    {soa.dueDate && (
                      <span>
                        Due: <span className="font-mono">{formatDisplayDate(soa.dueDate)}</span>
                      </span>
                    )}
                    {soa.deferredBy && <span>Held by {soa.deferredBy}</span>}
                  </div>
                  {soa.deferReason && (
                    <p className="text-[11px] text-slate-500">Reason: {soa.deferReason}</p>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm font-bold tabular-nums text-slate-900">
                    {formatPesoDisplay(soa.totalDue)}
                  </span>
                  {canDeferManage && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onEditDefer(soa)}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                    >
                      Edit Hold
                    </button>
                  )}
                  {canReleaseNow ? (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => onReleaseDefer(soa)}
                      className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                      title={
                        isMatured
                          ? 'Clear matured hold flag in sheet'
                          : 'Admin Override: move back to Online Pay immediately'
                      }
                    >
                      {isBusy ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Unlock className="h-3.5 w-3.5" />
                      )}
                      {isMatured ? 'Clear Hold' : 'Release (Admin Override)'}
                    </button>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-2.5 py-1.5 text-[11px] font-medium text-slate-500"
                      title="Early release before maturity requires Admin Override (online_defer_override)"
                    >
                      <Lock className="h-3 w-3" />
                      Admin Override Only
                    </span>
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
