import { useEffect } from 'react';
import { CheckCircle2, X } from 'lucide-react';

interface ToastBannerProps {
  message: string | null;
  onDismiss: () => void;
  durationMs?: number;
}

/**
 * Non-blocking bottom-right toast notification that auto-dismisses without shifting page layout.
 */
export function ToastBanner({ message, onDismiss, durationMs = 5000 }: ToastBannerProps) {
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => {
      onDismiss();
    }, durationMs);
    return () => window.clearTimeout(timer);
  }, [message, durationMs, onDismiss]);

  if (!message) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed right-5 bottom-5 z-40 flex max-w-sm items-start gap-2.5 rounded-lg border border-emerald-200 bg-white px-4 py-3 text-xs text-slate-900 shadow-xl"
    >
      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
      <p className="flex-1 leading-relaxed font-medium text-slate-800">{message}</p>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notification"
        className="rounded p-0.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 shrink-0"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
