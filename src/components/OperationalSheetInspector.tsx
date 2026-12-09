import { useState } from 'react';
import { Check, Copy, FileSpreadsheet, RefreshCw } from 'lucide-react';
import {
  DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  OperationalSpreadsheetAnalysis,
  inspectOperationalSpreadsheet,
  inspectOperationalSpreadsheetViaAppsScript,
} from '../services/sheetsDatabase';
import { GoogleSignInButton } from './GoogleSignInButton';

interface OperationalSheetInspectorProps {
  portalAppsScriptUrl: string;
  googleConnected: boolean;
  googleAccountEmail: string | null;
  isConnectingGoogle: boolean;
  onConnectGoogleReadOnly: () => Promise<void>;
}

export function OperationalSheetInspector({
  portalAppsScriptUrl,
  googleConnected,
  googleAccountEmail,
  isConnectingGoogle,
  onConnectGoogleReadOnly,
}: OperationalSheetInspectorProps) {
  const [mode, setMode] = useState<'apps_script' | 'sheets_oauth'>(
    portalAppsScriptUrl ? 'apps_script' : 'sheets_oauth'
  );
  const [customScriptUrl, setCustomScriptUrl] = useState('');
  const [useCustomUrl, setUseCustomUrl] = useState(!portalAppsScriptUrl);
  const [spreadsheetId, setSpreadsheetId] = useState(DEFAULT_OPERATIONAL_SPREADSHEET_ID);
  const [tabsInput, setTabsInput] = useState('For_Process, SOA');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<OperationalSpreadsheetAnalysis | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);

  const effectiveScriptUrl = useCustomUrl ? customScriptUrl.trim() : portalAppsScriptUrl.trim();

  const handleAnalyze = async () => {
    setError(null);
    const tabs = tabsInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (tabs.length === 0) {
      setError('Specify at least one tab name (e.g., For_Process, SOA).');
      return;
    }

    setIsAnalyzing(true);
    try {
      if (mode === 'apps_script') {
        if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(effectiveScriptUrl)) {
          setError(
            'Connect your unified Code.gs v2.0.0 Web App URL ending in /exec first.'
          );
          return;
        }
        const result = await inspectOperationalSpreadsheetViaAppsScript(
          effectiveScriptUrl,
          spreadsheetId,
          tabs
        );
        setAnalysis(result);
      } else {
        const result = await inspectOperationalSpreadsheet(spreadsheetId, tabs);
        setAnalysis(result);
      }
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Could not read the operational spreadsheet.';
      if (message.includes('Unsupported action: opsInspect')) {
        setError(
          'Your deployed Apps Script is still on v1.x. Copy Code.gs (Unified Bridge v2.0) below into Apps Script and publish a New version under Manage deployments (same /exec URL).'
        );
      } else {
        setError(message);
      }
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleCopyJson = async () => {
    if (!analysis) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(analysis, null, 2));
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-6 py-5 lg:flex-row lg:items-center">
        <div className="flex items-start gap-3">
          <FileSpreadsheet className="mt-0.5 h-5 w-5 shrink-0 text-slate-500" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Operational Billing Sheet Inspector (Read-Only)
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Uses your single unified <span className="font-mono">Code.gs</span> bridge (or Google
              OAuth) to inspect <span className="font-mono">For_Process</span> and{' '}
              <span className="font-mono">SOA</span> headers, formulas, types, and shared keys.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => {
                setMode('apps_script');
                setError(null);
              }}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'apps_script'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Unified Apps Script
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('sheets_oauth');
                setError(null);
              }}
              className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                mode === 'sheets_oauth'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Google OAuth
            </button>
          </div>

          {analysis && (
            <button
              type="button"
              onClick={() => void handleCopyJson()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {copiedJson ? (
                <Check className="h-3.5 w-3.5 text-emerald-700" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copiedJson ? 'Schema JSON Copied' : 'Copy Schema JSON'}
            </button>
          )}
        </div>
      </div>

      <div className="space-y-4 px-6 py-5">
        {mode === 'apps_script' && useCustomUrl && (
          <div>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="ops-script-url"
                className="block text-xs font-medium text-slate-700"
              >
                Apps Script Web App URL
              </label>
              {portalAppsScriptUrl && (
                <button
                  type="button"
                  onClick={() => setUseCustomUrl(false)}
                  className="text-xs font-medium text-blue-700 hover:underline"
                >
                  Use connected portal URL
                </button>
              )}
            </div>
            <input
              id="ops-script-url"
              type="url"
              value={customScriptUrl}
              onChange={(e) => setCustomScriptUrl(e.target.value)}
              placeholder="https://script.google.com/macros/s/.../exec"
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
            />
          </div>
        )}

        <div className="grid grid-cols-1 gap-4 md:grid-cols-12">
          <div className="md:col-span-6">
            <label
              htmlFor="ops-sheet-id"
              className="block text-xs font-medium text-slate-700"
            >
              Operational Spreadsheet ID
            </label>
            <input
              id="ops-sheet-id"
              type="text"
              value={spreadsheetId}
              onChange={(e) => setSpreadsheetId(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
            />
          </div>

          <div className="md:col-span-4">
            <label
              htmlFor="ops-sheet-tabs"
              className="block text-xs font-medium text-slate-700"
            >
              Focus Tabs (comma-separated)
            </label>
            <input
              id="ops-sheet-tabs"
              type="text"
              value={tabsInput}
              onChange={(e) => setTabsInput(e.target.value)}
              placeholder="For_Process, SOA"
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
            />
          </div>

          <div className="flex items-end md:col-span-2">
            {mode === 'apps_script' || googleConnected ? (
              <button
                type="button"
                onClick={() => void handleAnalyze()}
                disabled={isAnalyzing}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isAnalyzing ? 'animate-spin' : ''}`} />
                {isAnalyzing ? 'Analyzing...' : 'Analyze'}
              </button>
            ) : (
              <GoogleSignInButton
                onClick={() => void onConnectGoogleReadOnly()}
                disabled={isConnectingGoogle}
                label={isConnectingGoogle ? 'Connecting...' : 'Sign in'}
                fullWidth
              />
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          {mode === 'apps_script' ? (
            <>
              <span>
                {!useCustomUrl && portalAppsScriptUrl
                  ? 'Using your already-connected portal Apps Script URL (requires Code.gs v2.0.0 deployed as New version).'
                  : 'Enter your deployed Code.gs v2.0.0 Web App URL above.'}
              </span>
              {!useCustomUrl && portalAppsScriptUrl && (
                <button
                  type="button"
                  onClick={() => setUseCustomUrl(true)}
                  className="font-medium text-slate-600 hover:text-slate-900 hover:underline"
                >
                  Use different URL
                </button>
              )}
            </>
          ) : googleConnected ? (
            <span>
              Authorized read-only via Google Sheets OAuth (
              <span className="font-medium text-slate-700">
                {googleAccountEmail || 'Connected Google account'}
              </span>
              ).
            </span>
          ) : (
            <span>
              Sign in with a Google account that has view access to inspect For_Process and SOA directly.
            </span>
          )}
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800"
          >
            {error}
          </div>
        )}

        {analysis && (
          <div className="space-y-5 border-t border-slate-200 pt-5">
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {analysis.spreadsheetTitle}
                </h3>
                <p className="mt-0.5 text-xs text-slate-500">
                  All tabs detected ({analysis.allTabs.length}):{' '}
                  <span className="font-mono text-slate-700">
                    {analysis.allTabs.map((t) => t.title).join(', ')}
                  </span>
                </p>
              </div>
              {analysis.sharedHeaders.length > 0 && (
                <p className="text-xs text-slate-600">
                  Shared headers:{' '}
                  <span className="font-mono font-medium text-slate-900">
                    {analysis.sharedHeaders.join(', ')}
                  </span>
                </p>
              )}
            </div>

            {analysis.focusTabs.map((tab) => (
              <div key={tab.sheetName} className="overflow-hidden rounded-md border border-slate-200">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
                  <span className="font-mono text-xs font-semibold text-slate-900">
                    {tab.sheetName}
                  </span>
                  {tab.found ? (
                    <span className="text-xs text-slate-500 tabular-nums">
                      Header row #{tab.headerRowIndex} · {tab.columns.length} columns ·{' '}
                      {tab.sampledDataRows} data rows sampled (grid {tab.gridRowCount}×
                      {tab.gridColumnCount})
                    </span>
                  ) : (
                    <span className="text-xs font-medium text-amber-700">
                      Tab not found in spreadsheet
                    </span>
                  )}
                </div>

                {tab.found && tab.columns.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 bg-white text-slate-500">
                          <th className="px-3.5 py-2 font-medium">Col</th>
                          <th className="px-3.5 py-2 font-medium">Header</th>
                          <th className="px-3.5 py-2 font-medium">Type</th>
                          <th className="px-3.5 py-2 font-medium">Populated</th>
                          <th className="px-3.5 py-2 font-medium">Samples / Distinct Values</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {tab.columns.map((col) => (
                          <tr key={`${tab.sheetName}-${col.columnLetter}`} className="hover:bg-slate-50/60">
                            <td className="px-3.5 py-2 font-mono text-slate-500">
                              {col.columnLetter}
                            </td>
                            <td className="px-3.5 py-2 font-medium text-slate-900">
                              {col.header}
                              {col.hasFormulas && (
                                <span className="ml-1.5 font-mono text-[11px] font-normal text-blue-700">
                                  (formula)
                                </span>
                              )}
                            </td>
                            <td className="px-3.5 py-2 font-mono text-slate-600">
                              {col.inferredType}
                            </td>
                            <td className="px-3.5 py-2 text-slate-600 tabular-nums">
                              {col.nonEmptyCount}
                            </td>
                            <td className="px-3.5 py-2 text-slate-600">
                              {col.distinctValues && col.distinctValues.length > 0
                                ? col.distinctValues.join(' | ')
                                : col.samples.join(' · ') || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
