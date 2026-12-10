import { useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileSpreadsheet,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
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
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<OperationalSpreadsheetAnalysis | null>(null);
  const [copiedJson, setCopiedJson] = useState(false);
  const [tabFilter, setTabFilter] = useState('');
  const [expandedTabs, setExpandedTabs] = useState<Set<string>>(() => new Set());

  const effectiveScriptUrl = useCustomUrl ? customScriptUrl.trim() : portalAppsScriptUrl.trim();

  const handleAnalyzeWholeFile = async () => {
    setError(null);
    const cleanId = spreadsheetId.trim();
    if (!cleanId) {
      setError('Enter a valid Google Spreadsheet ID to analyze.');
      return;
    }

    setIsAnalyzing(true);
    try {
      let result: OperationalSpreadsheetAnalysis;
      if (mode === 'apps_script') {
        if (!/^https:\/\/script\.google\.com\/macros\/s\/.+\/exec$/.test(effectiveScriptUrl)) {
          setError('Connect your unified Code.gs Web App URL ending in /exec first.');
          return;
        }
        result = await inspectOperationalSpreadsheetViaAppsScript(effectiveScriptUrl, cleanId);
      } else {
        result = await inspectOperationalSpreadsheet(cleanId);
      }

      setAnalysis(result);
      setTabFilter('');
      // Expand all tabs that contain columns so the entire file schema is immediately readable
      setExpandedTabs(
        new Set(result.focusTabs.filter((t) => t.columns.length > 0).map((t) => t.sheetName))
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Could not analyze the spreadsheet workbook.';
      if (message.includes('Unsupported action: opsInspect')) {
        setError(
          'Your deployed Apps Script is still on v1.x. Copy Code.gs below into Apps Script and publish a New version under Manage deployments (same /exec URL).'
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

  const toggleTabExpanded = (sheetName: string) => {
    setExpandedTabs((prev) => {
      const next = new Set(prev);
      if (next.has(sheetName)) {
        next.delete(sheetName);
      } else {
        next.add(sheetName);
      }
      return next;
    });
  };

  const filteredTabs = useMemo(() => {
    if (!analysis) return [];
    const q = tabFilter.trim().toLowerCase();
    if (!q) return analysis.focusTabs;
    return analysis.focusTabs.filter(
      (tab) =>
        tab.sheetName.toLowerCase().includes(q) ||
        tab.columns.some((c) => c.header.toLowerCase().includes(q))
    );
  }, [analysis, tabFilter]);

  const summaryStats = useMemo(() => {
    if (!analysis) return null;
    const totalTabs = analysis.focusTabs.length;
    const populatedTabs = analysis.focusTabs.filter((t) => t.columns.length > 0).length;
    const emptyTabs = totalTabs - populatedTabs;
    const totalColumns = analysis.focusTabs.reduce((acc, t) => acc + t.columns.length, 0);
    return { totalTabs, populatedTabs, emptyTabs, totalColumns };
  }, [analysis]);

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-6 py-5 lg:flex-row lg:items-center">
        <div className="flex items-start gap-3">
          <FileSpreadsheet className="mt-0.5 h-5 w-5 shrink-0 text-slate-500" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Workbook Schema Analyzer (Whole File · Read-Only)
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">
              Analyzes every worksheet tab in the entire Google Spreadsheet — headers, formulas,
              column types, row counts, and shared keys across the whole file.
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
              {copiedJson ? 'Full JSON Copied' : 'Copy Full JSON'}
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
          <div className="md:col-span-9">
            <label
              htmlFor="ops-sheet-id"
              className="block text-xs font-medium text-slate-700"
            >
              Google Spreadsheet ID (analyzes all tabs automatically)
            </label>
            <input
              id="ops-sheet-id"
              type="text"
              value={spreadsheetId}
              onChange={(e) => setSpreadsheetId(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
            />
          </div>

          <div className="flex items-end md:col-span-3">
            {mode === 'apps_script' || googleConnected ? (
              <button
                type="button"
                onClick={() => void handleAnalyzeWholeFile()}
                disabled={isAnalyzing}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isAnalyzing ? 'animate-spin' : ''}`} />
                {isAnalyzing ? 'Analyzing Whole File...' : 'Analyze Whole File'}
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
                  ? 'Using your connected portal Apps Script URL to profile every tab in the workbook.'
                  : 'Enter your deployed Code.gs Web App URL above.'}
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
              Sign in with a Google account that has view access to analyze the entire spreadsheet.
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

        {analysis && summaryStats && (
          <div className="space-y-4 border-t border-slate-200 pt-5">
            {/* Workbook Summary & Filter Bar */}
            <div className="flex flex-col justify-between gap-3 md:flex-row md:items-center">
              <div className="min-w-0">
                <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                  <h3 className="text-sm font-semibold text-slate-900">
                    {analysis.spreadsheetTitle}
                  </h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {summaryStats.totalTabs} tabs ({summaryStats.populatedTabs} with headers/data ·{' '}
                    {summaryStats.emptyTabs} empty) · {summaryStats.totalColumns} total columns
                  </span>
                </div>
                {analysis.sharedHeaders.length > 0 && (
                  <p className="mt-1 text-xs text-slate-500">
                    Shared headers across tabs:{' '}
                    <span className="font-mono text-slate-700">
                      {analysis.sharedHeaders.join(', ')}
                    </span>
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <div className="relative w-56">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={tabFilter}
                    onChange={(e) => setTabFilter(e.target.value)}
                    placeholder="Filter tabs or headers..."
                    aria-label="Filter analyzed tabs or headers"
                    className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-7 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                  />
                  {tabFilter && (
                    <button
                      type="button"
                      onClick={() => setTabFilter('')}
                      aria-label="Clear filter"
                      className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() =>
                    setExpandedTabs(new Set(analysis.focusTabs.map((t) => t.sheetName)))
                  }
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Expand All
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedTabs(new Set())}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                >
                  Collapse All
                </button>
              </div>
            </div>

            {/* Per-Tab Collapsible Schema Cards */}
            <div className="space-y-2.5">
              {filteredTabs.length === 0 ? (
                <div className="rounded-md border border-slate-200 px-4 py-6 text-center text-xs text-slate-500">
                  No tabs or column headers match &ldquo;{tabFilter}&rdquo;.
                </div>
              ) : (
                filteredTabs.map((tab) => {
                  const isExpanded = expandedTabs.has(tab.sheetName);
                  const isEmpty = tab.columns.length === 0;

                  return (
                    <div
                      key={tab.sheetName}
                      className="overflow-hidden rounded-md border border-slate-200"
                    >
                      <button
                        type="button"
                        onClick={() => toggleTabExpanded(tab.sheetName)}
                        className="flex w-full flex-wrap items-center justify-between gap-2 bg-slate-50 px-4 py-2.5 text-left transition-colors hover:bg-slate-100/80"
                      >
                        <div className="flex items-center gap-2 min-w-0">
                          {isExpanded ? (
                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                          ) : (
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                          )}
                          <span className="font-mono text-xs font-semibold text-slate-900">
                            {tab.sheetName}
                          </span>
                          {isEmpty && (
                            <span className="text-[11px] font-medium text-amber-700">
                              · Empty (no headers/rows)
                            </span>
                          )}
                        </div>

                        <span className="text-xs text-slate-500 tabular-nums">
                          {isEmpty
                            ? `Grid ${tab.gridRowCount}×${tab.gridColumnCount}`
                            : `Header row #${tab.headerRowIndex} · ${tab.columns.length} cols · ${tab.sampledDataRows} sampled rows (grid ${tab.gridRowCount}×${tab.gridColumnCount})`}
                        </span>
                      </button>

                      {isExpanded && (
                        <div className="border-t border-slate-200 bg-white">
                          {isEmpty ? (
                            <p className="px-4 py-3 text-xs text-slate-500">
                              This worksheet currently has no header row or populated data cells.
                            </p>
                          ) : (
                            <div className="overflow-x-auto">
                              <table className="w-full border-collapse text-left text-xs">
                                <thead>
                                  <tr className="border-b border-slate-200 bg-white text-slate-500">
                                    <th className="px-3.5 py-2 font-medium">Col</th>
                                    <th className="px-3.5 py-2 font-medium">Header</th>
                                    <th className="px-3.5 py-2 font-medium">Type</th>
                                    <th className="px-3.5 py-2 font-medium">Populated</th>
                                    <th className="px-3.5 py-2 font-medium">
                                      Samples / Distinct Values
                                    </th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-slate-100">
                                  {tab.columns.map((col) => (
                                    <tr
                                      key={`${tab.sheetName}-${col.columnLetter}`}
                                      className="hover:bg-slate-50/60"
                                    >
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
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
