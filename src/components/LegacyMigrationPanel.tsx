import { useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  Copy,
  Database,
  Download,
  ExternalLink,
  EyeOff,
  FileSearch,
  Layers,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import {
  LEGACY_MIGRATION_SOURCE_SPREADSHEET_ID,
  clearMigratedArchiveSafe,
  commitLegacyMigration,
  inspectLegacyMigrationSource,
  runLegacyMigrationDryRun,
  wipeOperationalTestDataSafe,
} from '../services/billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import {
  ClearMigratedArchiveResult,
  LegacyFeeAllocationMode,
  LegacyMigrationCommitResult,
  LegacyMigrationDryRunResult,
  LegacySheetProfile,
  LegacySourceInspectionReport,
  WipeOperationalTestDataResult,
  WipeableTestTab,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';

function formatPesoAmount(value: number): string {
  const num = Number.isFinite(value) ? value : 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}₱${Math.abs(num).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

interface LegacyMigrationPanelProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  isFullAdmin: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
}

type ColumnPreviewTab = 'rfpRequest' | 'cvOr' | 'dataBase';

const CONFIRM_WIPE_PHRASE = 'CLEAR MIGRATED';
const CONFIRM_TEST_WIPE_PHRASE = 'WIPE TEST DATA';
const ALL_WIPEABLE_TEST_TABS: WipeableTestTab[] = [
  'SOA',
  'Online_Payment',
  'RFP_Request',
  'CV_OR',
];

export function LegacyMigrationPanel({
  currentUser,
  dbConfig,
  isFullAdmin,
  onRequestConfirm,
}: LegacyMigrationPanelProps) {
  const [inspecting, setInspecting] = useState(false);
  const [inspection, setInspection] = useState<LegacySourceInspectionReport | null>(null);
  const [previewTab, setPreviewTab] = useState<ColumnPreviewTab>('rfpRequest');
  const [showColumnsTable, setShowColumnsTable] = useState(true);
  const [copiedJson, setCopiedJson] = useState(false);

  const [feeAllocationMode, setFeeAllocationMode] =
    useState<LegacyFeeAllocationMode>('EQUAL_SPLIT');
  const [runningDryRun, setRunningDryRun] = useState(false);
  const [dryRunResult, setDryRunResult] = useState<LegacyMigrationDryRunResult | null>(null);

  const [committing, setCommitting] = useState(false);
  const [commitResult, setCommitResult] = useState<LegacyMigrationCommitResult | null>(null);

  const [wipePhrase, setWipePhrase] = useState('');
  const [wipeIncludeStaging, setWipeIncludeStaging] = useState(false);
  const [wiping, setWiping] = useState(false);
  const [wipeResult, setWipeResult] = useState<ClearMigratedArchiveResult | null>(null);

  const [testWipeTabs, setTestWipeTabs] = useState<WipeableTestTab[]>([
    'SOA',
    'Online_Payment',
    'RFP_Request',
    'CV_OR',
  ]);
  const [testWipePhrase, setTestWipePhrase] = useState('');
  const [testWipeSandbox, setTestWipeSandbox] = useState(true);
  const [testWipeResetPromoted, setTestWipeResetPromoted] = useState(false);
  const [testWiping, setTestWiping] = useState(false);
  const [testWipeResult, setTestWipeResult] = useState<WipeOperationalTestDataResult | null>(null);

  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const operationalSpreadsheetId = DEFAULT_OPERATIONAL_SPREADSHEET_ID;
  const legacyUrl = `https://docs.google.com/spreadsheets/d/${LEGACY_MIGRATION_SOURCE_SPREADSHEET_ID}/edit`;
  const operationalUrl = `https://docs.google.com/spreadsheets/d/${operationalSpreadsheetId}/edit`;

  const handleInspectSource = async () => {
    setInspecting(true);
    setErrorMessage(null);
    try {
      const report = await inspectLegacyMigrationSource(dbConfig);
      setInspection(report);
      setShowColumnsTable(true);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to inspect legacy source spreadsheet.'
      );
    } finally {
      setInspecting(false);
    }
  };

  const handleCopyInspectionJson = async () => {
    if (!inspection) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(inspection, null, 2));
      setCopiedJson(true);
      setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      // ignore clipboard restrictions
    }
  };

  const handleDownloadInspectionJson = () => {
    if (!inspection) return;
    const blob = new Blob([JSON.stringify(inspection, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `legacy-2026-source-inspection-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleRunDryRun = () => {
    setErrorMessage(null);
    const modeLabel =
      feeAllocationMode === 'EQUAL_SPLIT'
        ? 'Equal Split Across RFP SOAs (centavo-exact)'
        : 'Full Amount on Primary RFP Account';

    onRequestConfirm({
      title: 'Run Legacy 2026 Dry-Run Staging',
      description:
        'Reads the legacy 2026 workbook strictly read-only, flattens CV_OR, allocates non-SOA extra charges, and writes temporary staging tabs (_Stage_Migrated_Bills & _Migration_Audit_Review). Zero changes are made to Migrated_Bills_2025, LUT_Accnts, or live operational tabs.',
      details: [
        `Legacy Source (Read-Only): ${LEGACY_MIGRATION_SOURCE_SPREADSHEET_ID}`,
        `Non-SOA Fee Allocation: ${modeLabel}`,
        'Staging Outputs: _Stage_Migrated_Bills & _Migration_Audit_Review',
        'Live Operational Tabs & LUT_Accnts: Untouched',
      ],
      confirmLabel: 'Run Dry-Run Staging',
      tone: 'primary',
      onConfirm: async () => {
        setRunningDryRun(true);
        setErrorMessage(null);
        setCommitResult(null);
        try {
          const result = await runLegacyMigrationDryRun(
            dbConfig,
            feeAllocationMode
          );
          setDryRunResult(result);
        } catch (err) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Legacy migration dry-run failed.'
          );
          throw err;
        } finally {
          setRunningDryRun(false);
        }
      },
    });
  };

  const handleCommitMigration = () => {
    if (!isFullAdmin) return;
    setErrorMessage(null);
    onRequestConfirm({
      title: 'Commit Staged Records to Migrated_Bills_2025',
      description:
        'Replaces the contents of Migrated_Bills_2025 using the verified _Stage_Migrated_Bills tab as flat, zero-formula historical reference records. Includes automatic rollback if any write or row-count check fails. Live tabs and LUT_Accnts are never touched.',
      details: [
        `Target Archive Tab ONLY: ${operationalSpreadsheetId} / Migrated_Bills_2025`,
        dryRunResult
          ? `Last Dry-Run Staged Rows: ${dryRunResult.totalStagedRows.toLocaleString()} (${dryRunResult.proceededRows.toLocaleString()} Proceeded, ${dryRunResult.cancelledRows.toLocaleString()} Cancelled)`
          : 'Source Tab: _Stage_Migrated_Bills',
        'Auto-Rollback: Restores prior Migrated_Bills_2025 snapshot automatically on failure',
        'Live Operational Tabs & LUT_Accnts: Strictly untouched',
      ],
      confirmLabel: 'Commit to Migrated_Bills_2025',
      tone: 'primary',
      onConfirm: async () => {
        setCommitting(true);
        setErrorMessage(null);
        setWipeResult(null);
        try {
          const result = await commitLegacyMigration(dbConfig, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          setCommitResult(result);
        } catch (err) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to commit legacy migration.'
          );
          throw err;
        } finally {
          setCommitting(false);
        }
      },
    });
  };

  const handleEmergencyWipe = () => {
    if (!isFullAdmin) return;
    if (wipePhrase.trim().toUpperCase() !== CONFIRM_WIPE_PHRASE) return;

    setErrorMessage(null);
    onRequestConfirm({
      title: 'Emergency Wipe: Clear Migrated_Bills_2025 Only',
      description:
        'Deletes all migrated data rows inside Migrated_Bills_2025 while preserving the sheet tab and headers. Does NOT affect For_Process, SOA, Online_Payment, RFP_Request, CV_OR, LUT_Accnts, or Users. Logged in Audit_Change_Log as MIGRATION_RESET.',
      details: [
        `Target Sheet (Hard-Pinned): ${operationalSpreadsheetId} / Migrated_Bills_2025`,
        `Delete Temporary Staging Tabs: ${
          wipeIncludeStaging ? 'Yes (_Stage_Migrated_Bills & _Migration_Audit_Review)' : 'No (Keep staging tabs)'
        }`,
        'Live Operational Tabs & LUT_Accnts: Guaranteed untouched',
      ],
      confirmLabel: 'Clear Migrated Sheet Now',
      tone: 'danger',
      onConfirm: async () => {
        setWiping(true);
        setErrorMessage(null);
        try {
          const result = await clearMigratedArchiveSafe(dbConfig, {
            confirmPhrase: CONFIRM_WIPE_PHRASE,
            includeStaging: wipeIncludeStaging,
            actor: {
              username: currentUser.username,
              role: currentUser.accessLevel,
            },
          });
          setWipeResult(result);
          setCommitResult(null);
          setWipePhrase('');
        } catch (err) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to clear Migrated_Bills_2025.'
          );
          throw err;
        } finally {
          setWiping(false);
        }
      },
    });
  };

  const toggleTestWipeTab = (tab: WipeableTestTab) => {
    setTestWipeTabs((prev) =>
      prev.includes(tab) ? prev.filter((t) => t !== tab) : [...prev, tab]
    );
  };

  const handleWipeOperationalTestData = () => {
    if (!isFullAdmin) return;
    if (testWipePhrase.trim().toUpperCase() !== CONFIRM_TEST_WIPE_PHRASE) return;
    if (testWipeTabs.length === 0 && !testWipeSandbox && !testWipeResetPromoted) return;

    setErrorMessage(null);
    onRequestConfirm({
      title: 'Formula-Safe Wipe: Clear Operational Test Data',
      description:
        'Clears user-entered test rows from the selected live operational tabs while preserving Row 1 headers, sheet tabs, and ALL formula cells (including the RFP_Request formula grid). NEVER touches For_Process, LUT_Accnts, Users, or Migrated_Bills_2025 data rows.',
      details: [
        `Selected Operational Tabs: ${testWipeTabs.length > 0 ? testWipeTabs.join(', ') : 'None'}`,
        `Clear _Transitory_* Test Sandbox: ${testWipeSandbox ? 'Yes' : 'No'}`,
        `Reset Migrated_To_Live Tags -> Proceeded: ${testWipeResetPromoted ? 'Yes' : 'No (Keep promoted tags)'}`,
        'Protected Tabs (Untouched): For_Process, Migrated_Bills_2025 rows, LUT_*, IR_SiteSub, Users',
      ],
      confirmLabel: 'Wipe Test Data Safely',
      tone: 'danger',
      onConfirm: async () => {
        setTestWiping(true);
        setErrorMessage(null);
        try {
          const result = await wipeOperationalTestDataSafe(dbConfig, {
            confirmPhrase: CONFIRM_TEST_WIPE_PHRASE,
            tabs: testWipeTabs,
            includeTransitorySandbox: testWipeSandbox,
            resetPromotedTags: testWipeResetPromoted,
            actor: {
              username: currentUser.username,
              role: currentUser.accessLevel,
            },
          });
          setTestWipeResult(result);
          setTestWipePhrase('');
        } catch (err) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to wipe operational test data.'
          );
          throw err;
        } finally {
          setTestWiping(false);
        }
      },
    });
  };

  const activeProfile: LegacySheetProfile | null = inspection
    ? inspection[previewTab]
    : null;

  const isWipeUnlocked =
    isFullAdmin && wipePhrase.trim().toUpperCase() === CONFIRM_WIPE_PHRASE;
  const isTestWipeUnlocked =
    isFullAdmin &&
    testWipePhrase.trim().toUpperCase() === CONFIRM_TEST_WIPE_PHRASE &&
    (testWipeTabs.length > 0 || testWipeSandbox || testWipeResetPromoted);

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-6 py-5 lg:flex-row lg:items-center">
        <div className="flex items-start gap-3">
          <Archive className="mt-0.5 h-5 w-5 shrink-0 text-slate-600" />
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-semibold text-slate-900">
                Legacy 2026 Historical Migration &amp; Safeguard Console
              </h2>
              <span className="rounded border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                Historical Ref Only · LUT_Accnts Excluded
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Extracts legacy 2026 <span className="font-mono">RFP_Request</span> + flattened{' '}
              <span className="font-mono">CV_OR</span> from the read-only source workbook into{' '}
              <span className="font-mono">Migrated_Bills_2025</span> without formulas or live tab
              side effects. Requires <span className="font-mono">Code.gs v2.7.0</span> and Viewer
              access on the legacy file for the Apps Script deployer account.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <a
            href={legacyUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            Legacy Source
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          <a
            href={operationalUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            Operational DB
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
        </div>
      </div>

      {/* Error banner */}
      {errorMessage && (
        <div className="mx-6 mt-5 flex items-start gap-2.5 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          <div className="min-w-0">
            <p className="font-semibold">Migration Action Failed</p>
            <p className="mt-0.5 break-words">{errorMessage}</p>
          </div>
        </div>
      )}

      <div className="divide-y divide-slate-200">
        {/* STAGE 1: READ-ONLY SOURCE INSPECTOR */}
        <div className="px-6 py-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Stage 1 · Read-Only Legacy Source Discovery
              </h3>
              <p className="mt-0.5 text-xs text-slate-600">
                Profiles all tabs, hidden/filler columns, formula cells, cancelled rows, non-SOA fee
                candidates, and <span className="font-mono">CV_OR</span> duplicates in{' '}
                <span className="font-mono">{LEGACY_MIGRATION_SOURCE_SPREADSHEET_ID}</span>.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {inspection && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleCopyInspectionJson()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    {copiedJson ? (
                      <Check className="h-3.5 w-3.5 text-emerald-700" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedJson ? 'Copied JSON' : 'Copy JSON'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadInspectionJson}
                    className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export JSON
                  </button>
                </>
              )}
              <button
                type="button"
                disabled={inspecting}
                onClick={() => void handleInspectSource()}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
              >
                {inspecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileSearch className="h-3.5 w-3.5" />
                )}
                {inspecting ? 'Inspecting Source…' : 'Inspect Legacy Source (Read-Only)'}
              </button>
            </div>
          </div>

          {inspection && (
            <div className="mt-4 space-y-4">
              {/* Source Metadata + Diagnostic KPI Grid */}
              <div className="grid grid-cols-2 gap-3 lg:grid-cols-6">
                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    RFP_Request Rows
                  </p>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {(inspection.rfpDiagnostics?.nonEmptyDataRows ?? 0).toLocaleString()}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {(inspection.rfpDiagnostics?.distinctRfpCount ?? 0).toLocaleString()} distinct
                    RFPs
                  </p>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Hidden / Filler Cols
                  </p>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {inspection.rfpRequest.hiddenColumnsCount ?? 0} /{' '}
                    {inspection.rfpRequest.likelyFillerColumnsCount ?? 0}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    of {inspection.rfpRequest.totalColumns ?? 0} RFP_Request cols
                  </p>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Cancelled Rows
                  </p>
                  <p className="mt-1 font-mono text-base font-semibold text-amber-700 tabular-nums">
                    {(inspection.rfpDiagnostics?.cancelledRowCount ?? 0).toLocaleString()}
                  </p>
                  <p className="text-[11px] text-slate-500">Tagged &amp; preserved</p>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Non-SOA Fees
                  </p>
                  <p className="mt-1 font-mono text-base font-semibold text-blue-700 tabular-nums">
                    {(inspection.rfpDiagnostics?.nonSoaFeeCandidateCount ?? 0).toLocaleString()}
                  </p>
                  <p className="text-[11px] text-slate-500">RFP-only extra charges</p>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    CV_OR Rows
                  </p>
                  <p className="mt-1 font-mono text-base font-semibold text-slate-900 tabular-nums">
                    {(inspection.cvOrDiagnostics?.nonEmptyRows ?? 0).toLocaleString()}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {(inspection.cvOrDiagnostics?.exactDuplicateRows ?? 0).toLocaleString()} dupes
                  </p>
                </div>

                <div className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5">
                  <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    CV_OR Conflicts
                  </p>
                  <p className="mt-1 font-mono text-base font-semibold text-amber-700 tabular-nums">
                    {(inspection.cvOrDiagnostics?.multiCvConflictRfps ?? 0).toLocaleString()}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    {(inspection.cvOrDiagnostics?.blankRfpRows ?? 0).toLocaleString()} blank-RFP
                  </p>
                </div>
              </div>

              {/* Tabs & Mapped Columns Summary */}
              <div className="rounded-md border border-slate-200 bg-slate-50/70 px-4 py-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-slate-800">
                    Workbook: <span className="font-normal">{inspection.sourceSpreadsheetTitle}</span>{' '}
                    ({inspection.tabCount} tabs)
                  </p>
                  <button
                    type="button"
                    onClick={() => setShowColumnsTable((prev) => !prev)}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    {showColumnsTable ? 'Hide Column Map' : 'Show Column Map'}
                  </button>
                </div>
                {inspection.rfpDiagnostics?.mappedKeyColumns && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {Object.entries(inspection.rfpDiagnostics.mappedKeyColumns).map(
                      ([key, colHeader]) => (
                        <span
                          key={key}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[11px] text-slate-700"
                        >
                          <span className="font-medium text-slate-500">{key}:</span>
                          <span className="font-mono">{colHeader}</span>
                        </span>
                      )
                    )}
                  </div>
                )}
              </div>

              {/* Column Profiler Table */}
              {showColumnsTable && (
                <div className="rounded-md border border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(
                        [
                          ['rfpRequest', `RFP_Request (${inspection.rfpRequest.totalColumns ?? 0})`],
                          ['cvOr', `CV_OR (${inspection.cvOr.totalColumns ?? 0})`],
                          ['dataBase', `Data base (${inspection.dataBase.totalColumns ?? 0})`],
                        ] as Array<[ColumnPreviewTab, string]>
                      ).map(([tabKey, label]) => (
                        <button
                          key={tabKey}
                          type="button"
                          onClick={() => setPreviewTab(tabKey)}
                          className={`rounded px-2.5 py-1 text-xs font-medium transition-colors ${
                            previewTab === tabKey
                              ? 'bg-slate-900 text-white'
                              : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    {activeProfile?.found && (
                      <span className="text-[11px] text-slate-500">
                        Header Row #{activeProfile.headerRowNumber} ·{' '}
                        {(activeProfile.populatedRows ?? 0).toLocaleString()} populated rows
                      </span>
                    )}
                  </div>

                  {activeProfile?.found && activeProfile.columns && activeProfile.columns.length > 0 ? (
                    <div className="max-h-72 overflow-auto">
                      <table className="min-w-full border-collapse text-left text-xs">
                        <thead className="sticky top-0 bg-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                          <tr>
                            <th className="border-b border-slate-200 px-3 py-2">Col</th>
                            <th className="border-b border-slate-200 px-3 py-2">Header</th>
                            <th className="border-b border-slate-200 px-3 py-2">Visibility</th>
                            <th className="border-b border-slate-200 px-3 py-2 text-right">
                              Formula %
                            </th>
                            <th className="border-b border-slate-200 px-3 py-2 text-right">
                              Fill %
                            </th>
                            <th className="border-b border-slate-200 px-3 py-2">Sample Values</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {activeProfile.columns.map((col) => (
                            <tr
                              key={`${col.colIndex}-${col.colLetter}`}
                              className={
                                col.isLikelyFiller
                                  ? 'bg-amber-50/50 text-slate-600'
                                  : 'bg-white text-slate-800'
                              }
                            >
                              <td className="px-3 py-1.5 font-mono text-[11px] font-semibold">
                                {col.colLetter}
                              </td>
                              <td className="px-3 py-1.5 font-medium">
                                {col.header || <span className="italic text-slate-400">(blank)</span>}
                              </td>
                              <td className="px-3 py-1.5">
                                <div className="flex flex-wrap items-center gap-1">
                                  {col.isHiddenColumn ? (
                                    <span className="inline-flex items-center gap-1 rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-700">
                                      <EyeOff className="h-3 w-3" />
                                      Hidden
                                    </span>
                                  ) : (
                                    <span className="text-[11px] text-slate-500">Visible</span>
                                  )}
                                  {col.isLikelyFiller && (
                                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800">
                                      Filler/Helper
                                    </span>
                                  )}
                                  {col.errorCellCountInSample > 0 && (
                                    <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
                                      {col.errorCellCountInSample} err
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                                {col.formulaRatePct}%
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                                {col.nonEmptyRatePct}%
                              </td>
                              <td className="max-w-xs truncate px-3 py-1.5 font-mono text-[11px] text-slate-600">
                                {col.sampleValues.length > 0 ? col.sampleValues.join(' | ') : '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="px-4 py-6 text-center text-xs text-slate-500">
                      Tab not found or contains no columns in the legacy workbook.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* STAGE 2: DRY-RUN STAGING */}
        <div className="px-6 py-5">
          <div className="flex flex-col justify-between gap-4 lg:flex-row lg:items-start">
            <div className="space-y-2.5">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Stage 2 · Non-SOA Fee Allocation &amp; Dry-Run Staging
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  Builds flat, zero-formula rows inside temporary tabs{' '}
                  <span className="font-mono">_Stage_Migrated_Bills</span> and{' '}
                  <span className="font-mono">_Migration_Audit_Review</span> with flattened{' '}
                  <span className="font-mono">CV_OR</span> history and monthly reconciliation against{' '}
                  <span className="font-mono">Data base</span>.
                </p>
              </div>

              {/* Allocation Mode Toggle */}
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <span className="text-xs font-medium text-slate-700">
                  Non-SOA Extra Charges (e.g. Transaction Fee):
                </span>
                <div className="inline-flex rounded-md border border-slate-300 bg-slate-50 p-0.5">
                  <button
                    type="button"
                    onClick={() => setFeeAllocationMode('EQUAL_SPLIT')}
                    className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                      feeAllocationMode === 'EQUAL_SPLIT'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-700 hover:bg-white'
                    }`}
                  >
                    Equal Split Across RFP SOAs
                  </button>
                  <button
                    type="button"
                    onClick={() => setFeeAllocationMode('PRIMARY_ACCOUNT')}
                    className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
                      feeAllocationMode === 'PRIMARY_ACCOUNT'
                        ? 'bg-slate-900 text-white'
                        : 'text-slate-700 hover:bg-white'
                    }`}
                  >
                    Full Amount on Primary Account
                  </button>
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={runningDryRun}
              onClick={handleRunDryRun}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {runningDryRun ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {runningDryRun ? 'Running Dry-Run…' : 'Run Dry-Run Staging'}
            </button>
          </div>

          {dryRunResult && (
            <div className="mt-4 space-y-4">
              <div className="rounded-md border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-900">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-semibold">
                    <CheckCircle2 className="h-4 w-4 text-emerald-700" />
                    Dry-Run Staging Complete ({dryRunResult.feeAllocationMode})
                  </span>
                  <span className="font-mono text-[11px] text-emerald-800">
                    {dryRunResult.stageSheetName} &amp; {dryRunResult.auditSheetName}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
                {[
                  ['Staged Total', dryRunResult.totalStagedRows, 'text-slate-900'],
                  ['Proceeded', dryRunResult.proceededRows, 'text-emerald-700'],
                  ['Cancelled', dryRunResult.cancelledRows, 'text-amber-700'],
                  ['Dup Superseded', dryRunResult.duplicateSupersededRows, 'text-amber-700'],
                  ['Needs Review', dryRunResult.needsReviewRows, 'text-red-700'],
                  ['CV/OR Matched', dryRunResult.cvOrMatchedRows, 'text-blue-700'],
                  ['Fee Rows Added', dryRunResult.feeStats.generatedFeeRows, 'text-slate-900'],
                  ['Audit Flags', dryRunResult.auditFindingCount, 'text-amber-800'],
                ].map(([label, val, color]) => (
                  <div
                    key={String(label)}
                    className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2"
                  >
                    <p className="text-[10px] font-medium uppercase tracking-wide text-slate-500">
                      {label}
                    </p>
                    <p className={`mt-0.5 font-mono text-sm font-semibold tabular-nums ${color}`}>
                      {Number(val).toLocaleString()}
                    </p>
                  </div>
                ))}
              </div>

              {dryRunResult.monthlyReconciliation.length > 0 && (
                <div className="rounded-md border border-slate-200">
                  <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                      <Layers className="h-3.5 w-3.5 text-slate-500" />
                      Monthly Checksum Reconciliation (Migrated Active vs. Legacy Data base Summary)
                    </span>
                  </div>
                  <div className="max-h-56 overflow-auto">
                    <table className="min-w-full border-collapse text-left text-xs">
                      <thead className="sticky top-0 bg-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                        <tr>
                          <th className="border-b border-slate-200 px-3 py-1.5">Month</th>
                          <th className="border-b border-slate-200 px-3 py-1.5 text-right">
                            Migrated Active Total
                          </th>
                          <th className="border-b border-slate-200 px-3 py-1.5 text-right">
                            Legacy Data base Summary
                          </th>
                          <th className="border-b border-slate-200 px-3 py-1.5 text-right">
                            Variance
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                        {dryRunResult.monthlyReconciliation.map((row) => (
                          <tr key={row.month} className="bg-white">
                            <td className="px-3 py-1.5 font-sans font-medium text-slate-800">
                              {row.month}
                            </td>
                            <td className="px-3 py-1.5 text-right text-slate-800">
                              {formatPesoAmount(row.migratedActiveTotal)}
                            </td>
                            <td className="px-3 py-1.5 text-right text-slate-700">
                              {row.dataBaseSummaryTotal
                                ? formatPesoAmount(row.dataBaseSummaryTotal)
                                : '—'}
                            </td>
                            <td
                              className={`px-3 py-1.5 text-right font-semibold ${
                                Math.abs(row.variance) < 0.01
                                  ? 'text-emerald-700'
                                  : 'text-amber-700'
                              }`}
                            >
                              {formatPesoAmount(row.variance)}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* STAGE 4: COMMIT VERIFIED STAGING */}
        <div className="px-6 py-5">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Stage 4 · Commit Verified Staging to Migrated_Bills_2025
                </h3>
                {!isFullAdmin && (
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                    Administrator Only
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-600">
                Atomically copies verified rows from{' '}
                <span className="font-mono">_Stage_Migrated_Bills</span> into{' '}
                <span className="font-mono">Migrated_Bills_2025</span>. Automatically restores the
                prior archive snapshot if any write or verification error occurs.
              </p>
            </div>

            <button
              type="button"
              disabled={!isFullAdmin || committing}
              onClick={handleCommitMigration}
              className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {committing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <UploadCloud className="h-3.5 w-3.5" />
              )}
              {committing ? 'Committing…' : 'Commit to Migrated_Bills_2025'}
            </button>
          </div>

          {commitResult && (
            <div className="mt-3 flex items-start gap-2.5 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
              <div>
                <p className="font-semibold">
                  Committed {commitResult.committedRows.toLocaleString()} historical rows to{' '}
                  <span className="font-mono">{commitResult.archiveSheetName}</span>
                </p>
                <p className="mt-0.5 text-emerald-800">
                  Workspace snapshot cache cleared. Reports &amp; Historical Account Ledgers now
                  read the updated flat archive immediately.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* ISOLATED EMERGENCY WIPE SAFEGUARD */}
        <div className="bg-red-50/40 px-6 py-5">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-red-900">
                    Isolated Emergency Safeguard · Clear Migrated Sheet Only
                  </h3>
                  <span className="rounded border border-red-200 bg-red-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-red-800">
                    Hard-Pinned to Migrated_Bills_2025
                  </span>
                </div>
                <p className="mt-1 text-xs text-red-800/90">
                  If a migration fails or looks corrupted, use this safeguard to wipe all rows in{' '}
                  <span className="font-mono font-semibold">Migrated_Bills_2025</span> while keeping
                  the tab and headers intact. Live operational tabs (
                  <span className="font-mono">For_Process</span>,{' '}
                  <span className="font-mono">SOA</span>,{' '}
                  <span className="font-mono">Online_Payment</span>,{' '}
                  <span className="font-mono">RFP_Request</span>,{' '}
                  <span className="font-mono">CV_OR</span>,{' '}
                  <span className="font-mono">LUT_Accnts</span>) and the User DB can never be
                  touched by this action.
                </p>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1 max-w-xs">
                  <label className="block text-[11px] font-semibold text-red-900">
                    Type <span className="font-mono">{CONFIRM_WIPE_PHRASE}</span> to unlock
                  </label>
                  <input
                    type="text"
                    value={wipePhrase}
                    disabled={!isFullAdmin || wiping}
                    onChange={(e) => setWipePhrase(e.target.value)}
                    placeholder={CONFIRM_WIPE_PHRASE}
                    className="mt-1 w-full rounded-md border border-red-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-red-500 focus:outline-none disabled:bg-slate-100"
                  />
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-red-900 select-none pb-1.5">
                  <input
                    type="checkbox"
                    checked={wipeIncludeStaging}
                    disabled={!isFullAdmin || wiping}
                    onChange={(e) => setWipeIncludeStaging(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-red-300 text-red-600 focus:ring-red-500"
                  />
                  Also delete temporary <span className="font-mono">_Stage_*</span> &amp; audit tabs
                </label>

                <button
                  type="button"
                  disabled={!isWipeUnlocked || wiping}
                  onClick={handleEmergencyWipe}
                  className="inline-flex items-center gap-1.5 rounded-md bg-red-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {wiping ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  {wiping ? 'Clearing Archive…' : 'Clear Migrated_Bills_2025'}
                </button>
              </div>

              {wipeResult && (
                <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-white px-3.5 py-2.5 text-xs text-emerald-900">
                  <Database className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                  <div>
                    <p className="font-semibold">
                      Safeguard Completed: Cleared {wipeResult.clearedRows.toLocaleString()} row(s)
                      from <span className="font-mono">{wipeResult.archiveSheetName}</span>
                    </p>
                    <p className="mt-0.5 text-slate-600">
                      Live operational tabs &amp; User DB untouched.
                      {wipeResult.removedStagingTabs.length > 0
                        ? ` Removed staging tabs: ${wipeResult.removedStagingTabs.join(', ')}.`
                        : ''}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* FORMULA-SAFE OPERATIONAL TEST DATA WIPE */}
        <div className="bg-amber-50/40 px-6 py-5">
          <div className="flex items-start gap-3">
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
            <div className="min-w-0 flex-1 space-y-3">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-slate-900">
                    Pre-Cutover Cleanup · Wipe Operational Test Data (Formula-Safe)
                  </h3>
                  <span className="text-[11px] font-medium text-amber-800">
                    Preserves RFP_Request Formulas · Migrated_Bills_2025 &amp; LUT_Accnts Protected
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-700">
                  Safely wipes test records from live{' '}
                  <span className="font-mono">SOA</span>,{' '}
                  <span className="font-mono">Online_Payment</span>,{' '}
                  <span className="font-mono">RFP_Request</span>, and{' '}
                  <span className="font-mono">CV_OR</span> before starting live cutover. Keeps Row 1
                  headers and preserves every formula cell in{' '}
                  <span className="font-mono">RFP_Request</span>. Never alters{' '}
                  <span className="font-mono">For_Process</span>,{' '}
                  <span className="font-mono">Migrated_Bills_2025</span> data rows,{' '}
                  <span className="font-mono">LUT_*</span>, or <span className="font-mono">Users</span>.
                </p>
              </div>

              {/* Tab checkboxes */}
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-800">
                {ALL_WIPEABLE_TEST_TABS.map((tab) => (
                  <label key={tab} className="inline-flex items-center gap-1.5 select-none">
                    <input
                      type="checkbox"
                      checked={testWipeTabs.includes(tab)}
                      disabled={!isFullAdmin || testWiping}
                      onChange={() => toggleTestWipeTab(tab)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-amber-700 focus:ring-amber-600"
                    />
                    <span className="font-mono font-medium">{tab}</span>
                  </label>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700">
                <label className="inline-flex items-center gap-1.5 select-none">
                  <input
                    type="checkbox"
                    checked={testWipeSandbox}
                    disabled={!isFullAdmin || testWiping}
                    onChange={(e) => setTestWipeSandbox(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-amber-700 focus:ring-amber-600"
                  />
                  Also clear <span className="font-mono">_Transitory_*</span> sandbox rows
                </label>

                <label className="inline-flex items-center gap-1.5 select-none">
                  <input
                    type="checkbox"
                    checked={testWipeResetPromoted}
                    disabled={!isFullAdmin || testWiping}
                    onChange={(e) => setTestWipeResetPromoted(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-slate-300 text-amber-700 focus:ring-amber-600"
                  />
                  Also revert <span className="font-mono">Migrated_To_Live</span> tags back to{' '}
                  <span className="font-mono">Proceeded</span>
                </label>
              </div>

              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div className="flex-1 max-w-xs">
                  <label className="block text-[11px] font-semibold text-slate-800">
                    Type <span className="font-mono">{CONFIRM_TEST_WIPE_PHRASE}</span> to unlock
                  </label>
                  <input
                    type="text"
                    value={testWipePhrase}
                    disabled={!isFullAdmin || testWiping}
                    onChange={(e) => setTestWipePhrase(e.target.value)}
                    placeholder={CONFIRM_TEST_WIPE_PHRASE}
                    className="mt-1 w-full rounded-md border border-amber-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-amber-600 focus:outline-none disabled:bg-slate-100"
                  />
                </div>

                <button
                  type="button"
                  disabled={!isTestWipeUnlocked || testWiping}
                  onClick={handleWipeOperationalTestData}
                  className="inline-flex items-center gap-1.5 rounded-md bg-amber-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-amber-800 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {testWiping ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="h-3.5 w-3.5" />
                  )}
                  {testWiping ? 'Wiping Test Data…' : 'Wipe Operational Test Data'}
                </button>
              </div>

              {testWipeResult && (
                <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-white px-3.5 py-2.5 text-xs text-emerald-900">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
                  <div>
                    <p className="font-semibold">
                      Test Data Wipe Complete · {testWipeResult.totalClearedRows.toLocaleString()}{' '}
                      row(s) cleared cleanly
                    </p>
                    <p className="mt-0.5 text-slate-600">
                      {testWipeResult.tabResults
                        .map(
                          (t) =>
                            `${t.sheetName}: ${t.clearedRows}${
                              t.preservedFormulas ? ' (formulas preserved)' : ''
                            }`
                        )
                        .join(' · ')}
                      {testWipeResult.revertedPromotedRows > 0
                        ? ` · Reset ${testWipeResult.revertedPromotedRows} Migrated_To_Live tag(s)`
                        : ''}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
