import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Lock, Printer, Trash2 } from 'lucide-react';
import { PendingRfpLockRecord } from '../utils/pendingRfpLock';
import { formatPesoDisplay } from '../services/billingService';

interface PendingRfpLockoutModalProps {
  record: PendingRfpLockRecord | null;
  reason?: 'reopened' | 'navigation';
  blockedTargetLabel?: string;
  onResumeAndEnterRfp: () => void;
  onConfirmDiscardAndUnlock: () => void;
}

export const PendingRfpLockoutModal: React.FC<PendingRfpLockoutModalProps> = ({
  record,
  reason = 'reopened',
  blockedTargetLabel,
  onResumeAndEnterRfp,
  onConfirmDiscardAndUnlock,
}) => {
  const [showDiscardStep, setShowDiscardStep] = useState(false);
  const [attestedNoRfpCreated, setAttestedNoRfpCreated] = useState(false);

  // Reset discard attestation whenever modal opens/changes
  useEffect(() => {
    setShowDiscardStep(false);
    setAttestedNoRfpCreated(false);
  }, [record?.openedAt, reason, blockedTargetLabel]);

  // Swallow Escape so user cannot casually dismiss the lockout overlay
  useEffect(() => {
    if (!record) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [record]);

  if (!record) return null;

  const formattedOpenedTime = (() => {
    try {
      const dt = new Date(record.openedAt);
      if (Number.isNaN(dt.getTime())) return '';
      return dt.toLocaleString('en-US', {
        month: 'short',
        day: '2-digit',
        hour: 'numeric',
        minute: '2-digit',
      });
    } catch {
      return '';
    }
  })();

  const accountSummary = record.lines
    .slice(0, 4)
    .map((l) => `${l.accountNo} (${l.month} ${l.year})`)
    .join(', ');
  const extraCount = Math.max(0, record.lines.length - 4);

  const overlay = (
    <div
      className="rfp-print-hide fixed inset-0 z-[55] flex items-center justify-center bg-slate-950/75 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pending-rfp-lockout-title"
    >
      <div className="w-full max-w-xl rounded-xl border-2 border-rose-300 bg-white shadow-2xl overflow-hidden">
        <div className="bg-rose-50 border-b border-rose-200 px-5 py-4 flex items-start gap-3">
          <div className="p-2 rounded-lg bg-rose-100 text-rose-700 shrink-0 mt-0.5">
            <Lock className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2
              id="pending-rfp-lockout-title"
              className="text-base font-bold text-rose-950"
            >
              Portal Locked — Official RFP Number Required
            </h2>
            <p className="text-xs text-rose-900/90 mt-1 leading-relaxed">
              {reason === 'navigation' && blockedTargetLabel ? (
                <>
                  Cannot open <strong>{blockedTargetLabel}</strong> yet. You have an unsaved RFP
                  packet whose Print View was already opened
                  {record.wasPrinted ? ' and printed' : ''}.
                </>
              ) : (
                <>
                  An unsaved RFP packet from your previous session was restored. Because its Print
                  View was already opened{record.wasPrinted ? ' and printed' : ''}, an RFP may
                  already exist in your external RFP generator.
                </>
              )}{' '}
              Enter and save the official <strong>YYYY-MM-NNNNNNN</strong> RFP Number before
              continuing.
            </p>
          </div>
        </div>

        <div className="px-5 py-4 space-y-4">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900">
                {record.developer || '—'} · {record.payee || 'Utility'}
              </span>
              <span className="font-mono font-bold text-slate-900 tabular-nums">
                {formatPesoDisplay(String(record.totalAmount))}
              </span>
            </div>
            <div className="text-[11px] text-slate-600 space-y-1">
              <div>
                <strong>Bills ({record.lines.length}):</strong> {accountSummary}
                {extraCount > 0 ? ` +${extraCount} more` : ''}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <strong>Type:</strong>{' '}
                  {record.createSource === 'online_liquidation'
                    ? 'Online Liquidation'
                    : 'Regular SOA'}{' '}
                  ({record.rfpPayType})
                </span>
                {formattedOpenedTime && (
                  <span>
                    <strong>Opened:</strong> {formattedOpenedTime}
                  </span>
                )}
              </div>
              {record.wasPrinted && (
                <div className="text-rose-800 font-semibold">
                  Printed in portal:{' '}
                  {record.printedJobs.length > 0
                    ? record.printedJobs.join(', ')
                    : 'Supporting Attachments'}
                </div>
              )}
            </div>
          </div>

          {!showDiscardStep ? (
            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 pt-1">
              <button
                type="button"
                onClick={onResumeAndEnterRfp}
                className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-rose-700 text-xs font-bold text-white hover:bg-rose-800 transition-colors"
              >
                <Printer className="w-4 h-4" />
                Resume &amp; Enter Official RFP #
              </button>

              <button
                type="button"
                onClick={() => setShowDiscardStep(true)}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                No RFP Created — Cancel Draft…
              </button>
            </div>
          ) : (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-3.5 space-y-3 text-xs">
              <div className="flex items-start gap-2 text-amber-950">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  <strong>Only cancel if NO RFP was saved in your external RFP system.</strong>{' '}
                  Discarding will unlock the portal without recording an RFP in{' '}
                  <span className="font-mono">RFP_Request</span>.
                </span>
              </div>

              <label className="flex items-start gap-2 cursor-pointer select-none text-slate-900">
                <input
                  type="checkbox"
                  checked={attestedNoRfpCreated}
                  onChange={(e) => setAttestedNoRfpCreated(e.target.checked)}
                  className="mt-0.5 rounded border-slate-400"
                />
                <span>
                  I confirm that <strong>no RFP was created or saved</strong> in the external RFP
                  system for these {record.lines.length} bill
                  {record.lines.length === 1 ? '' : 's'}
                  {record.wasPrinted ? ' and any printed pages have been discarded' : ''}.
                </span>
              </label>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowDiscardStep(false);
                    setAttestedNoRfpCreated(false);
                  }}
                  className="px-3 py-1.5 rounded-md border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Go Back
                </button>
                <button
                  type="button"
                  disabled={!attestedNoRfpCreated}
                  onClick={onConfirmDiscardAndUnlock}
                  className="px-3.5 py-1.5 rounded-md bg-red-700 text-xs font-bold text-white hover:bg-red-800 disabled:opacity-45 transition-colors"
                >
                  Confirm Discard &amp; Unlock Portal
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(overlay, document.body) : overlay;
};
