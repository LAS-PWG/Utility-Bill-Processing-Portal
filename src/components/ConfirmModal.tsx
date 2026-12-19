import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ShieldCheck, X } from 'lucide-react';
import { ConfirmDialogState } from '../types/portal';

interface ConfirmModalProps {
  dialog: ConfirmDialogState | null;
  onClose: () => void;
  compactMobile?: boolean;
  mobilePreviewFrame?: boolean;
}

export function ConfirmModal({
  dialog,
  onClose,
  compactMobile = false,
  mobilePreviewFrame = false,
}: ConfirmModalProps) {
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dialog) return;
    setError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        if (!isSubmitting) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [dialog, isSubmitting, onClose]);

  if (!dialog) return null;

  const isDanger = dialog.tone === 'danger';

  const handleConfirm = async () => {
    setIsSubmitting(true);
    setError(null);
    try {
      await dialog.onConfirm();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to complete the spreadsheet update.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const overlayClass = compactMobile
    ? mobilePreviewFrame
      ? 'rfp-print-hide fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-3 backdrop-blur-[2px]'
      : 'rfp-print-hide fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/60 p-0 backdrop-blur-[2px]'
    : 'rfp-print-hide fixed inset-0 z-[60] flex items-end justify-center bg-slate-950/45 p-0 backdrop-blur-[2px] sm:items-center sm:p-4';

  const panelClass = compactMobile
    ? mobilePreviewFrame
      ? 'flex max-h-[82vh] w-full max-w-[400px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900'
      : 'flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900'
    : 'flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-slate-200 bg-white shadow-xl sm:max-h-[90vh] sm:max-w-lg sm:rounded-lg sm:border dark:border-slate-700 dark:bg-slate-900';

  const modalContent = (
    <div
      data-confirm-modal="true"
      className={overlayClass}
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isSubmitting) onClose();
      }}
    >
      <div className={panelClass}>
        <div className={compactMobile ? 'flex justify-center pt-2.5 pb-1' : 'flex justify-center pt-2.5 pb-1 sm:hidden'}>
          <div className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
        </div>

        <div
          className={
            compactMobile
              ? 'flex items-start justify-between gap-3 border-b border-slate-200 px-4 pt-2 pb-3 dark:border-slate-800'
              : 'flex items-start justify-between gap-3 border-b border-slate-200 px-4 pt-2 pb-3.5 sm:gap-4 sm:px-6 sm:py-5 dark:border-slate-800'
          }
        >
          <div className="flex min-w-0 items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border ${
                isDanger
                  ? 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-300'
                  : 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-900/60 dark:bg-blue-950/50 dark:text-blue-300'
              }`}
            >
              {isDanger ? <AlertTriangle className="h-4 w-4" /> : <ShieldCheck className="h-4 w-4" />}
            </div>
            <div className="min-w-0">
              <h2
                id="confirm-modal-title"
                className={
                  compactMobile
                    ? 'text-sm font-bold leading-snug text-slate-900 dark:text-white'
                    : 'text-sm font-bold leading-snug text-slate-900 sm:text-base sm:font-semibold dark:text-white'
                }
              >
                {dialog.title}
              </h2>
              <p
                className={
                  compactMobile
                    ? 'mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300'
                    : 'mt-1 text-xs leading-relaxed text-slate-600 sm:text-sm dark:text-slate-300'
                }
              >
                {dialog.description}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            aria-label="Close confirmation dialog"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-2 focus-visible:outline-blue-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div
          className={
            compactMobile
              ? 'min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3.5'
              : 'min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5'
          }
        >
          {dialog.details && dialog.details.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 dark:border-slate-800 dark:bg-slate-800/60">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Spreadsheet changes to apply
              </p>
              <ul
                className={
                  compactMobile
                    ? 'mt-2 space-y-1.5 text-xs text-slate-800 dark:text-slate-200'
                    : 'mt-2 space-y-1.5 text-xs text-slate-800 sm:text-sm dark:text-slate-200'
                }
              >
                {dialog.details.map((item, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span
                      className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400 dark:bg-slate-500"
                      aria-hidden="true"
                    />
                    <span className="break-words leading-snug">{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-xs text-red-800 sm:text-sm dark:border-red-900/60 dark:bg-red-950/50 dark:text-red-200"
            >
              {error}
            </div>
          )}
        </div>

        <div
          className={
            compactMobile
              ? 'grid grid-cols-2 gap-2 border-t border-slate-200 bg-slate-50/90 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900/95'
              : 'grid grid-cols-2 gap-2 border-t border-slate-200 bg-slate-50/80 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex sm:items-center sm:justify-end sm:gap-3 sm:px-6 sm:py-4 dark:border-slate-800 dark:bg-slate-900/95'
          }
        >
          <button
            type="button"
            onClick={onClose}
            disabled={isSubmitting}
            className={
              compactMobile
                ? 'h-11 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
                : 'h-11 rounded-xl border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700 sm:h-auto sm:rounded-md sm:py-2 sm:whitespace-nowrap sm:shrink-0 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
            }
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={isSubmitting}
            className={`transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 text-white ${
              compactMobile
                ? 'h-11 rounded-xl px-3 text-xs font-bold'
                : 'h-11 rounded-xl px-4 text-sm font-semibold sm:h-auto sm:rounded-md sm:py-2 sm:font-medium sm:whitespace-nowrap sm:shrink-0'
            } ${
              isDanger
                ? 'bg-red-700 hover:bg-red-800 focus-visible:outline-red-700'
                : 'bg-slate-900 hover:bg-slate-800 focus-visible:outline-blue-700 dark:bg-emerald-600 dark:hover:bg-emerald-500'
            }`}
          >
            {isSubmitting ? 'Applying…' : dialog.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
}
