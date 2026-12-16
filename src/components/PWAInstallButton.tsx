import { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { registerSW } from 'virtual:pwa-register';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';
import { PortalLogo } from './PortalLogo';

interface PWAInstallButtonProps {
  compact?: boolean;
  fullWidth?: boolean;
  onActionComplete?: () => void;
}

export function PWAInstallButton({
  compact = false,
  fullWidth = false,
  onActionComplete,
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  // Automatically hide once running as an installed standalone PWA
  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) {
        onActionComplete?.();
      }
      return;
    }
    setShowGuideModal(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        title={
          isInstallable
            ? 'Install Utility Bills Processing Portal as a desktop or mobile app'
            : 'How to install Utility Bills Processing Portal as a web app'
        }
        className={`print:hidden inline-flex items-center justify-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-blue-700 ${
          fullWidth ? 'w-full justify-start px-2.5 py-2 text-sm' : ''
        } ${
          isInstallable
            ? 'border-blue-700 bg-blue-700 text-white hover:bg-blue-800'
            : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-950'
        }`}
      >
        <Download className="h-3.5 w-3.5 shrink-0" />
        <span className={compact ? 'hidden xl:inline' : ''}>Install App</span>
      </button>

      {showGuideModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-guide-title"
          onClick={() => setShowGuideModal(false)}
        >
          <div
            className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <PortalLogo className="h-12 w-12 shrink-0" />
                <div>
                  <h3
                    id="pwa-install-guide-title"
                    className="font-display text-base font-bold text-slate-900"
                  >
                    Install Utility Bills Portal
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-500">
                    Launch directly from your desktop, dock, or home screen
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                aria-label="Close install instructions"
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isIOS ? (
              <div className="mt-4 space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700">
                <p className="flex items-center gap-1.5 font-semibold text-slate-900">
                  <Smartphone className="h-3.5 w-3.5 text-blue-700" />
                  Install on iPhone / iPad (Safari)
                </p>
                <ol className="list-decimal space-y-1.5 pl-4 leading-relaxed">
                  <li>
                    Tap the{' '}
                    <span className="inline-flex items-center gap-1 font-semibold text-slate-900">
                      <Share className="h-3 w-3" /> Share
                    </span>{' '}
                    button in the Safari toolbar.
                  </li>
                  <li>
                    Scroll down and tap{' '}
                    <span className="font-semibold text-slate-900">Add to Home Screen</span>.
                  </li>
                  <li>
                    Tap <span className="font-semibold text-slate-900">Add</span> to save the app
                    with the portal logo.
                  </li>
                </ol>
              </div>
            ) : (
              <div className="mt-4 space-y-3 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-xs text-slate-700">
                <div>
                  <p className="font-semibold text-slate-900">Chrome / Edge (Desktop &amp; Android)</p>
                  <p className="mt-1 leading-relaxed">
                    Open the portal URL directly in its own browser tab, then click the{' '}
                    <span className="font-semibold text-slate-900">Install</span> icon in the right
                    side of the address bar (or open the browser menu{' '}
                    <span className="font-semibold text-slate-900">⋮ → Cast, save, and share → Install page as app</span>
                    ).
                  </p>
                </div>
                <div className="border-t border-slate-200 pt-2.5">
                  <p className="font-semibold text-slate-900">Safari (Mac / iOS)</p>
                  <p className="mt-1 leading-relaxed">
                    On Mac, choose{' '}
                    <span className="font-semibold text-slate-900">File → Add to Dock</span>. On
                    iPhone/iPad, tap{' '}
                    <span className="font-semibold text-slate-900">Share → Add to Home Screen</span>
                    .
                  </p>
                </div>
              </div>
            )}

            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

export function OfflineIndicator() {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="print:hidden fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg border border-amber-600/30 bg-amber-600 px-3 py-1.5 text-xs font-medium text-white shadow-lg"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" />
      <span>Offline — Reconnect to load and save live Google Sheets data.</span>
    </div>
  );
}

/**
 * Non-intrusive PWA update toast (never silently reloads while editing SOAs/RFPs).
 * Checks for new GitHub Pages deployments every 15 minutes and prompts the user to refresh when ready.
 */
export function PWAUpdatePrompt() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const [isUpdating, setIsUpdating] = useState(false);
  const updateFnRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    let intervalId: number | undefined;
    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        setUpdateAvailable(true);
      },
      onRegisteredSW(swUrl, registration) {
        if (!registration) return;
        intervalId = window.setInterval(async () => {
          if (registration.installing || !navigator.onLine) return;
          try {
            const resp = await fetch(swUrl, {
              cache: 'no-store',
              headers: {
                cache: 'no-store',
                'cache-control': 'no-cache',
              },
            });
            if (resp?.status === 200) {
              await registration.update();
            }
          } catch {
            // Ignore transient offline or 502 proxy responses during background update checks
          }
        }, 15 * 60 * 1000);
      },
      onRegisterError() {
        // Ignore transient service worker registration failures (e.g. offline or dev server restart)
      },
    });
    updateFnRef.current = updateSW;
    return () => {
      if (intervalId !== undefined) window.clearInterval(intervalId);
    };
  }, []);

  if (!updateAvailable) return null;

  const handleRefreshNow = async () => {
    setIsUpdating(true);
    try {
      await updateFnRef.current?.(true);
    } catch {
      window.location.reload();
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="print:hidden fixed bottom-4 right-4 z-50 flex max-w-sm items-center gap-3 rounded-xl border border-slate-700/40 bg-slate-900 px-3.5 py-2.5 text-xs text-white shadow-xl"
    >
      <RefreshCw className={`h-4 w-4 shrink-0 text-blue-400 ${isUpdating ? 'animate-spin' : ''}`} />
      <div className="min-w-0 flex-1">
        <p className="font-semibold text-white">New portal version ready</p>
        <p className="text-[11px] text-slate-300">
          Refresh when you finish your current edit.
        </p>
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={isUpdating}
          onClick={() => void handleRefreshNow()}
          className="rounded-md bg-blue-600 px-2.5 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-blue-500 disabled:opacity-60 whitespace-nowrap"
        >
          {isUpdating ? 'Updating…' : 'Refresh'}
        </button>
        <button
          type="button"
          disabled={isUpdating}
          onClick={() => setUpdateAvailable(false)}
          title="Remind me later"
          aria-label="Dismiss update notification"
          className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
