import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Database,
  ExternalLink,
  Layers,
  RefreshCw,
  Scissors,
  Send,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import {
  ConfirmDialogState,
  PortalUser,
} from '../types/portal';
import {
  EXTERNAL_OUTBOUND_HEADERS,
  EXTERNAL_OUTBOUND_SHEET_NAME,
  EXTERNAL_OUTBOUND_SPREADSHEET_ID,
  Phase2SchemaInspection,
} from '../types/billing';
import {
  DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  DatabaseConfig,
} from '../services/sheetsDatabase';
import {
  backfillSoaPayeeSite,
  fetchBillingWorkspaceSnapshot,
  getExternalOutboundEnabledPref,
  getInternalOutboundEnabledPref,
  inspectPhase2Schema,
  setExternalOutboundEnabledPref,
  setInternalOutboundEnabledPref,
  slimOnlinePaymentSchema,
  slimRfpRequestSchema,
  syncExternalOutboundFeed,
  syncPrfOutboundFeed,
  trimForProcessBlankRows,
} from '../services/billingService';

interface Phase2SchemaOutboundPanelProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  isFullAdmin: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
}

const FORMULA_SNIPPETS: Array<{ id: string; label: string; description: string; formula: string }> = [
  {
    id: 'importrange',
    label: '1. Import Feed Tab (One-Time Allow Access)',
    description: 'Place in cell A1 of a helper tab (e.g. Status_Feed) inside your Submission System workbook:',
    formula: `=IMPORTRANGE("${EXTERNAL_OUTBOUND_SPREADSHEET_ID}", "${EXTERNAL_OUTBOUND_SHEET_NAME}!A:N")`,
  },
  {
    id: 'xlookup_reqid',
    label: '2. XLOOKUP by Request ID (Cols G:M = RFP No, RFP Date, CV No, CV Date, Pay Type, Pay Date, Status)',
    description: 'Returns all 7 live status columns in a single array lookup using Request ID in A2:',
    formula: `=IFERROR(XLOOKUP(A2, Status_Feed!$A:$A, Status_Feed!$G:$M), "")`,
  },
  {
    id: 'xlookup_helper',
    label: '3. Fallback XLOOKUP by Helper (Month_Year_AccountNo)',
    description: 'If Request ID is blank or mismatched, fall back to Col E (Helper = Month_Year_AccountNo):',
    formula: `=IFERROR(XLOOKUP(A2, Status_Feed!$A:$A, Status_Feed!$G:$M), IFERROR(XLOOKUP(MonthCell&"_"&YearCell&"_"&AccountCell, Status_Feed!$E:$E, Status_Feed!$G:$M), ""))`,
  },
];

export function Phase2SchemaOutboundPanel({
  currentUser,
  dbConfig,
  isFullAdmin,
  onRequestConfirm,
}: Phase2SchemaOutboundPanelProps) {
  const [inspection, setInspection] = useState<Phase2SchemaInspection | null>(null);
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<{
    tone: 'success' | 'error';
    message: string;
  } | null>(null);

  const [internalOutboundOn, setInternalOutboundOn] = useState<boolean>(() =>
    getInternalOutboundEnabledPref()
  );
  const [externalOutboundOn, setExternalOutboundOn] = useState<boolean>(() =>
    getExternalOutboundEnabledPref()
  );
  const [isSyncingExternal, setIsSyncingExternal] = useState(false);
  const [isSyncingInternal, setIsSyncingInternal] = useState(false);

  const [isRunningP2a01, setIsRunningP2a01] = useState(false);
  const [isRunningP2a02, setIsRunningP2a02] = useState(false);
  const [isRunningP2a04, setIsRunningP2a04] = useState(false);
  const [isRunningP2a05, setIsRunningP2a05] = useState(false);

  const [backupConfirmedRfp, setBackupConfirmedRfp] = useState(false);
  const [rfpPhrase, setRfpPhrase] = useState('');
  const [backupConfirmedOnline, setBackupConfirmedOnline] = useState(false);
  const [onlinePhrase, setOnlinePhrase] = useState('');

  const [copiedId, setCopiedId] = useState<string | null>(null);

  const runInspection = async () => {
    setIsInspecting(true);
    setInspectError(null);
    try {
      const res = await inspectPhase2Schema(dbConfig);
      setInspection(res);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to inspect Phase 2 schema.';
      setInspectError(
        msg.includes('Unsupported operational action')
          ? 'Code.gs v2.16.0 is not yet deployed. Republish scripts/google-apps-script/Code.gs as a New Version first, then click Inspect Workbook Health.'
          : msg
      );
    } finally {
      setIsInspecting(false);
    }
  };

  useEffect(() => {
    void runInspection();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dbConfig.appsScriptUrl]);

  const handleToggleInternal = () => {
    const next = !internalOutboundOn;
    setInternalOutboundOn(next);
    setInternalOutboundEnabledPref(next);
    setActionBanner({
      tone: 'success',
      message: next
        ? 'Internal Outbound (PRF_Outbound_Feed) auto-sync enabled.'
        : 'Internal Outbound (PRF_Outbound_Feed) auto-sync paused. External Outbound continues independently.',
    });
  };

  const handleToggleExternal = () => {
    const next = !externalOutboundOn;
    setExternalOutboundOn(next);
    setExternalOutboundEnabledPref(next);
    setActionBanner({
      tone: 'success',
      message: next
        ? 'External Outbound (Request_Status_Feed) auto-sync enabled.'
        : 'External Outbound (Request_Status_Feed) auto-sync paused.',
    });
  };

  const handleSyncExternalNow = async () => {
    setIsSyncingExternal(true);
    setActionBanner(null);
    try {
      const snap = await fetchBillingWorkspaceSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID, {
        forceRefresh: true,
      });
      const res = await syncExternalOutboundFeed(
        dbConfig,
        snap,
        { username: currentUser.username, role: currentUser.accessLevel },
        { trigger: 'manual' }
      );
      setActionBanner({
        tone: 'success',
        message: `Synced ${res.rowCount.toLocaleString()} request status row(s) to External Outbound (${res.sheetName}): ${res.appendedCount} appended, ${res.updatedCount} updated, ${res.unchangedCount} unchanged${res.retiredCount ? `, ${res.retiredCount} retired` : ''}.`,
      });
      void runInspection();
    } catch (err) {
      setActionBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : 'External Outbound sync failed.',
      });
    } finally {
      setIsSyncingExternal(false);
    }
  };

  const handleSyncInternalNow = async () => {
    setIsSyncingInternal(true);
    setActionBanner(null);
    try {
      const snap = await fetchBillingWorkspaceSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID, {
        forceRefresh: true,
      });
      const res = await syncPrfOutboundFeed(
        dbConfig,
        snap,
        { username: currentUser.username, role: currentUser.accessLevel },
        { excludeMigratedToLive: true, trigger: 'manual' }
      );
      setActionBanner({
        tone: 'success',
        message: `Synced ${res.rowCount.toLocaleString()} live Online row(s) to Internal Outbound (${res.sheetName}).`,
      });
      void runInspection();
    } catch (err) {
      setActionBanner({
        tone: 'error',
        message: err instanceof Error ? err.message : 'Internal Outbound sync failed.',
      });
    } finally {
      setIsSyncingInternal(false);
    }
  };

  const handleRunTrimForProcess = () => {
    onRequestConfirm({
      title: 'Trim For_Process Blank Rows (P2A-01)',
      description:
        'Deletes only empty/unused trailing rows strictly below the populated data + 500-row formula buffer (minimum 1,000 rows). Row 1 =QUERY(...) and all active rows remain completely untouched.',
      details: [
        `Current grid: ${inspection?.forProcess.maxRows.toLocaleString() ?? '—'} rows × ${inspection?.forProcess.maxCols ?? '—'} cols`,
        `Populated rows: ${inspection?.forProcess.populatedRows.toLocaleString() ?? '—'}`,
        `Target rows after trim: ${inspection?.forProcess.recommendedTargetRows.toLocaleString() ?? '1,000'}`,
        `Estimated cells reclaimed: ~${inspection?.forProcess.reclaimableCells.toLocaleString() ?? '0'} cells`,
      ],
      confirmLabel: 'Trim Blank Rows',
      tone: 'primary',
      onConfirm: async () => {
        setIsRunningP2a01(true);
        setActionBanner(null);
        try {
          const res = await trimForProcessBlankRows(dbConfig, currentUser.username);
          setActionBanner({
            tone: 'success',
            message:
              res.rowsDeleted > 0
                ? `P2A-01 complete: deleted ${res.rowsDeleted.toLocaleString()} blank rows from For_Process (${res.previousMaxRows.toLocaleString()} → ${res.newMaxRows.toLocaleString()}, ~${res.cellsFreed.toLocaleString()} cells freed).`
                : `For_Process is already trimmed (${res.newMaxRows.toLocaleString()} rows).`,
          });
          await runInspection();
        } catch (err) {
          setActionBanner({
            tone: 'error',
            message: err instanceof Error ? err.message : 'Failed to trim For_Process blank rows.',
          });
        } finally {
          setIsRunningP2a01(false);
        }
      },
    });
  };

  const handleRunBackfillSoa = () => {
    onRequestConfirm({
      title: 'Backfill SOA Payee, Site & Is One-Off (P2A-02)',
      description:
        'Ensures SOA has Payee, Site, and Is One-Off headers and fills ONLY blank Payee and Site cells using Online_Payment, IR_SiteSub, For_Process, RFP_Request, and LUT_Accnts. Never overwrites existing values.',
      details: [
        `SOA rows: ${inspection?.soa.rowCount.toLocaleString() ?? '—'}`,
        `Blank Payee cells: ${inspection?.soa.blankPayeeCount.toLocaleString() ?? '—'}`,
        `Blank Site cells: ${inspection?.soa.blankSiteCount.toLocaleString() ?? '—'}`,
        'Required before running P2A-05 (Slim Online_Payment).',
      ],
      confirmLabel: 'Run Safe Backfill',
      tone: 'primary',
      onConfirm: async () => {
        setIsRunningP2a02(true);
        setActionBanner(null);
        try {
          const res = await backfillSoaPayeeSite(dbConfig, currentUser.username);
          setActionBanner({
            tone: 'success',
            message: `P2A-02 complete: added headers [${res.addedHeaders.join(', ') || 'none'}], filled ${res.updatedPayeeCount} blank Payee(s) and ${res.updatedSiteCount} blank Site(s) across ${res.totalSoaRows} SOA rows.`,
          });
          await runInspection();
        } catch (err) {
          setActionBanner({
            tone: 'error',
            message: err instanceof Error ? err.message : 'Failed to backfill SOA columns.',
          });
        } finally {
          setIsRunningP2a02(false);
        }
      },
    });
  };

  const handleRunSlimRfp = () => {
    if (!backupConfirmedRfp || rfpPhrase.trim().toUpperCase() !== 'SLIM RFP') return;
    onRequestConfirm({
      title: 'Slim RFP_Request to 18 Pure-Data Columns (P2A-04)',
      description:
        'Flattens any remaining formula cells on kept columns to plain values and deletes the 14 redundant formula/lookup columns from RFP_Request (keeping Request ID, Account_No, Year, Month, Transaction Type, Biller, Developer, Pay Type, RFP No, RFP Date, RFP Amount, RFP Cancel, RFP Status, CV Number, CV Date, Payment Date, Expected Ebanking, Date Received).',
      details: [
        `Droppable columns detected: ${inspection?.rfpRequest.droppableColumnsPresent.join(', ') || 'None'}`,
        `Formula cells detected: ${inspection?.rfpRequest.formulaCellCount.toLocaleString() ?? '0'}`,
        'Cannot be undone automatically — ensure you made a File -> Make a copy backup of Utility Bill V2027 first.',
      ],
      confirmLabel: 'Slim RFP_Request Now',
      tone: 'danger',
      onConfirm: async () => {
        setIsRunningP2a04(true);
        setActionBanner(null);
        try {
          const res = await slimRfpRequestSchema(dbConfig, rfpPhrase.trim(), currentUser.username);
          setRfpPhrase('');
          setBackupConfirmedRfp(false);
          setActionBanner({
            tone: 'success',
            message: `P2A-04 complete: removed ${res.removedColumns.length} column(s), cleared ${res.formulasCleared} formula cell(s). RFP_Request now has ${res.remainingColumns.length} pure-data columns.`,
          });
          await runInspection();
        } catch (err) {
          setActionBanner({
            tone: 'error',
            message: err instanceof Error ? err.message : 'Failed to slim RFP_Request.',
          });
        } finally {
          setIsRunningP2a04(false);
        }
      },
    });
  };

  const handleRunSlimOnline = () => {
    if (!backupConfirmedOnline || onlinePhrase.trim().toUpperCase() !== 'SLIM ONLINE') return;
    onRequestConfirm({
      title: 'Slim Online_Payment & Merge Source Fund (P2A-05)',
      description:
        'Merges any non-blank Channel / Source Fund entries into Source Fund, then deletes the 6 copied SOA columns (Type, Year, Month, Payee, Developer, Link) plus the duplicate Channel / Source Fund column. All native Desk, Fee, Consolidation, and Override columns remain untouched.',
      details: [
        `Droppable columns detected: ${inspection?.onlinePayment.droppableColumnsPresent.join(', ') || 'None'}`,
        'SOA Payee column verified present (P2A-02 prerequisite met).',
        'Cannot be undone automatically — ensure you made a File -> Make a copy backup of Utility Bill V2027 first.',
      ],
      confirmLabel: 'Slim Online_Payment Now',
      tone: 'danger',
      onConfirm: async () => {
        setIsRunningP2a05(true);
        setActionBanner(null);
        try {
          const res = await slimOnlinePaymentSchema(
            dbConfig,
            onlinePhrase.trim(),
            currentUser.username
          );
          setOnlinePhrase('');
          setBackupConfirmedOnline(false);
          setActionBanner({
            tone: 'success',
            message: `P2A-05 complete: merged ${res.mergedChannelValues} Channel/Source Fund value(s) into Source Fund, removed ${res.removedColumns.length} column(s). Online_Payment now has ${res.remainingColumns.length} columns.`,
          });
          await runInspection();
        } catch (err) {
          setActionBanner({
            tone: 'error',
            message: err instanceof Error ? err.message : 'Failed to slim Online_Payment.',
          });
        } finally {
          setIsRunningP2a05(false);
        }
      },
    });
  };

  const handleCopyFormula = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const externalSheetUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
    EXTERNAL_OUTBOUND_SPREADSHEET_ID
  )}/edit`;
  const operationalSheetUrl = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
    DEFAULT_OPERATIONAL_SPREADSHEET_ID
  )}/edit`;

  const canSlimOnline = Boolean(inspection?.soa.hasPayeeCol) && !inspection?.onlinePayment.isAlreadyLean;

  return (
    <section className="space-y-6">
      {/* Header & Live Inspection Controls */}
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-4 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="h-4 w-4 text-blue-700" />
              <h3 className="text-base font-semibold text-slate-900">
                Phase 2A Lean Schema &amp; Phase 2B Split Outbound Bridge
              </h3>
            </div>
            <p className="mt-1 text-xs text-slate-600">
              Shrink live operational tabs (zero formulas on RFP_Request, self-contained SOA, trimmed For_Process) and run the dedicated 14-column External Outbound status feed while keeping Migrated_Bills_2026 and Internal PRF_Outbound_Feed untouched (Phase 2C pending).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <a
              href={externalSheetUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Open External Outbound
            </a>
            <button
              type="button"
              onClick={() => void runInspection()}
              disabled={isInspecting}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isInspecting ? 'animate-spin' : ''}`} />
              {isInspecting ? 'Inspecting...' : 'Inspect Workbook Health'}
            </button>
          </div>
        </div>

        {inspectError && (
          <div className="mt-4 flex items-start gap-2.5 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
            <div>
              <p className="font-semibold">Workbook inspection unavailable</p>
              <p className="mt-0.5">{inspectError}</p>
            </div>
          </div>
        )}

        {actionBanner && (
          <div
            className={`mt-4 flex items-start gap-2.5 rounded-md border px-4 py-3 text-xs ${
              actionBanner.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-red-200 bg-red-50 text-red-900'
            }`}
          >
            {actionBanner.tone === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-700" />
            ) : (
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-red-700" />
            )}
            <span className="leading-relaxed">{actionBanner.message}</span>
          </div>
        )}

        {/* Live Telemetry Cards */}
        {inspection && (
          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  For_Process (P2A-01)
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    inspection.forProcess.reclaimableCells === 0
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  {inspection.forProcess.reclaimableCells === 0 ? 'Trimmed' : 'Bloat Detected'}
                </span>
              </div>
              <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {inspection.forProcess.maxRows.toLocaleString()} grid rows ·{' '}
                {inspection.forProcess.populatedRows.toLocaleString()} used
              </p>
              <p className="mt-0.5 text-[11px] text-slate-600">
                Reclaimable: ~{inspection.forProcess.reclaimableCells.toLocaleString()} empty cells
              </p>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  SOA Self-Contained (P2A-02)
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    inspection.soa.hasPayeeCol &&
                    inspection.soa.hasSiteCol &&
                    inspection.soa.hasOneOffCol &&
                    inspection.soa.blankPayeeCount === 0
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  {inspection.soa.hasPayeeCol && inspection.soa.hasSiteCol && inspection.soa.hasOneOffCol
                    ? 'Headers Ready'
                    : 'Needs Backfill'}
                </span>
              </div>
              <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {inspection.soa.rowCount.toLocaleString()} rows · {inspection.soa.colCount} cols
              </p>
              <p className="mt-0.5 text-[11px] text-slate-600">
                Payee: {inspection.soa.hasPayeeCol ? `${inspection.soa.blankPayeeCount} blank` : 'Missing'} · Site:{' '}
                {inspection.soa.hasSiteCol ? `${inspection.soa.blankSiteCount} blank` : 'Missing'} · One-Off:{' '}
                {inspection.soa.hasOneOffCol ? 'OK' : 'Missing'}
              </p>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  RFP_Request (P2A-04)
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    inspection.rfpRequest.isAlreadyLean
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  {inspection.rfpRequest.isAlreadyLean ? 'Lean (Zero Formulas)' : `${inspection.rfpRequest.droppableColumnsPresent.length} Cols Droppable`}
                </span>
              </div>
              <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {inspection.rfpRequest.rowCount.toLocaleString()} rows · {inspection.rfpRequest.colCount} cols
              </p>
              <p className="mt-0.5 text-[11px] text-slate-600">
                Formula cells: {inspection.rfpRequest.formulaCellCount.toLocaleString()}
              </p>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Online_Payment (P2A-05)
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    inspection.onlinePayment.isAlreadyLean
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-amber-200 bg-amber-50 text-amber-800'
                  }`}
                >
                  {inspection.onlinePayment.isAlreadyLean
                    ? 'Lean'
                    : `${inspection.onlinePayment.droppableColumnsPresent.length} Cols Droppable`}
                </span>
              </div>
              <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {inspection.onlinePayment.rowCount.toLocaleString()} rows · {inspection.onlinePayment.colCount} cols
              </p>
              <p className="mt-0.5 text-[11px] text-slate-600">
                Duplicate Channel/Source Fund:{' '}
                {inspection.onlinePayment.hasDuplicateChannelCol ? 'Present (will merge)' : 'Cleaned'}
              </p>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Internal Outbound (P2B-INT)
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    internalOutboundOn
                      ? 'border-blue-200 bg-blue-50 text-blue-700'
                      : 'border-slate-200 bg-slate-100 text-slate-600'
                  }`}
                >
                  {internalOutboundOn ? 'Auto-Sync ON' : 'Paused'}
                </span>
              </div>
              <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {inspection.internalOutbound.exists
                  ? `${inspection.internalOutbound.rowCount.toLocaleString()} rows · ${inspection.internalOutbound.colCount} cols`
                  : 'Tab not created yet'}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-600">
                {inspection.internalOutbound.sheetName} (inside Utility Bill V2027)
              </p>
            </div>

            <div className="rounded-md border border-slate-200 bg-slate-50/70 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  External Outbound (P2B-EXT)
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                    !inspection.externalOutbound.accessible
                      ? 'border-red-200 bg-red-50 text-red-700'
                      : externalOutboundOn
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-slate-200 bg-slate-100 text-slate-600'
                  }`}
                >
                  {!inspection.externalOutbound.accessible
                    ? 'No Access'
                    : externalOutboundOn
                    ? 'Auto-Sync ON'
                    : 'Paused'}
                </span>
              </div>
              <p className="mt-1.5 font-mono text-sm font-semibold text-slate-900 tabular-nums">
                {inspection.externalOutbound.accessible
                  ? inspection.externalOutbound.exists
                    ? `${inspection.externalOutbound.rowCount.toLocaleString()} rows · ${inspection.externalOutbound.colCount} cols`
                    : 'Ready (will create Request_Status_Feed)'
                  : 'Share with Apps Script Owner'}
              </p>
              <p className="mt-0.5 truncate text-[11px] text-slate-600" title={inspection.externalOutbound.error || EXTERNAL_OUTBOUND_SPREADSHEET_ID}>
                {inspection.externalOutbound.error
                  ? inspection.externalOutbound.error
                  : `${EXTERNAL_OUTBOUND_SHEET_NAME} · ${EXTERNAL_OUTBOUND_SPREADSHEET_ID.slice(0, 14)}...`}
              </p>
            </div>
          </div>
        )}
      </div>

      {/* PHASE 2B: Split Outbound Bridge Controls & Submission System Formula Guide */}
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h4 className="text-sm font-semibold text-slate-900">
              Phase 2B — Split Outbound Bridge (Parallel Cutover)
            </h4>
            <p className="mt-0.5 text-xs text-slate-500">
              Run External Outbound (<code className="font-mono text-[11px]">{EXTERNAL_OUTBOUND_SHEET_NAME}</code>) alongside Internal Outbound until you update the Submission System lookup formula, then pause Internal Outbound here.
            </p>
          </div>
          <span className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-800 whitespace-nowrap">
            14 Lean Columns
          </span>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* External Outbound Card */}
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/30 p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h5 className="text-xs font-semibold text-slate-900">
                  P2B-EXT · External Outbound Status Feed (Primary Target)
                </h5>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  Dedicated file <code className="font-mono text-[10.5px]">{EXTERNAL_OUTBOUND_SPREADSHEET_ID}</code> · Tab <code className="font-mono text-[10.5px]">{EXTERNAL_OUTBOUND_SHEET_NAME}</code>. Emits Request ID, Account No, Year, Month, Helper, Transaction Type + RFP No/Date, CV No/Date, Pay Type, Pay Date, Status.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={externalOutboundOn}
                onClick={handleToggleExternal}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                  externalOutboundOn ? 'bg-emerald-600' : 'bg-slate-300'
                }`}
                title="Toggle automatic External Outbound sync on portal mutations"
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    externalOutboundOn ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleSyncExternalNow()}
                disabled={isSyncingExternal}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
              >
                <Send className={`h-3.5 w-3.5 ${isSyncingExternal ? 'animate-pulse' : ''}`} />
                {isSyncingExternal ? 'Syncing External Feed...' : 'Sync External Outbound Now'}
              </button>
              <a
                href={externalSheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <ExternalLink className="h-3 w-3" />
                Open File
              </a>
            </div>
          </div>

          {/* Internal Outbound Card */}
          <div className="rounded-lg border border-slate-200 bg-slate-50/60 p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h5 className="text-xs font-semibold text-slate-900">
                  P2B-INT · Internal Outbound (`PRF_Outbound_Feed`, 26 Cols)
                </h5>
                <p className="mt-0.5 text-[11px] text-slate-600">
                  Legacy tab inside <code className="font-mono text-[10.5px]">Utility Bill V2027</code>. Keep ON while your Submission System &amp; PRF Schedule still point here; switch OFF once formulas move to External Outbound.
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={internalOutboundOn}
                onClick={handleToggleInternal}
                className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                  internalOutboundOn ? 'bg-blue-700' : 'bg-slate-300'
                }`}
                title="Toggle automatic Internal PRF_Outbound_Feed sync on portal mutations"
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    internalOutboundOn ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void handleSyncInternalNow()}
                disabled={isSyncingInternal}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${isSyncingInternal ? 'animate-spin' : ''}`} />
                {isSyncingInternal ? 'Syncing Internal...' : 'Sync Internal Outbound Now'}
              </button>
              <a
                href={operationalSheetUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <ExternalLink className="h-3 w-3" />
                Open V2027
              </a>
            </div>
          </div>
        </div>

        {/* Columns Reference & Submission System Formulas */}
        <div className="mt-5 rounded-md border border-slate-200 bg-slate-50/70 p-4">
          <p className="text-xs font-semibold text-slate-800">
            External Feed Columns (A:N) &amp; Submission System Lookup Formulas
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {EXTERNAL_OUTBOUND_HEADERS.map((h, i) => (
              <span
                key={h}
                className="rounded border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10.5px] text-slate-700"
              >
                {String.fromCharCode(65 + i)}: {h}
              </span>
            ))}
          </div>
          <div className="mt-3 space-y-2.5">
            {FORMULA_SNIPPETS.map((s) => (
              <div key={s.id} className="rounded border border-slate-200 bg-white p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-800">{s.label}</span>
                  <button
                    type="button"
                    onClick={() => void handleCopyFormula(s.id, s.formula)}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10.5px] font-medium text-slate-700 hover:bg-slate-100"
                  >
                    {copiedId === s.id ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy
                      </>
                    )}
                  </button>
                </div>
                <p className="mt-0.5 text-[11px] text-slate-500">{s.description}</p>
                <code className="mt-1.5 block overflow-x-auto rounded bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-emerald-300">
                  {s.formula}
                </code>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* PHASE 2A: Guided Safe Execution Cards */}
      <div className="rounded-lg border border-slate-200 bg-white p-6">
        <div className="flex flex-col justify-between gap-2 border-b border-slate-100 pb-4 sm:flex-row sm:items-center">
          <div>
            <h4 className="text-sm font-semibold text-slate-900">
              Phase 2A — Guided Live Lean-Schema Actions (Execute in Order)
            </h4>
            <p className="mt-0.5 text-xs text-slate-500">
              Run P2A-01 and P2A-02 anytime (100% additive/non-destructive). Make a File → Make a copy backup of Utility Bill V2027 before running P2A-04 or P2A-05.
            </p>
          </div>
          {!isFullAdmin && (
            <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
              Administrator Only
            </span>
          )}
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* P2A-01 */}
          <div className="flex flex-col justify-between rounded-lg border border-slate-200 p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-bold text-blue-700">P2A-01</span>
                <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                  Safe / Zero Data Loss
                </span>
              </div>
              <h5 className="mt-1 text-sm font-semibold text-slate-900">
                Trim For_Process Blank Grid Rows
              </h5>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Removes trailing blank/unused rows (e.g. 50,500 → ~1,000 rows) while keeping Row 1 <code className="font-mono text-[11px]">=QUERY(...)</code> and a 500-row growth buffer untouched.
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-100">
              <button
                type="button"
                disabled={!isFullAdmin || isRunningP2a01 || (inspection !== null && inspection.forProcess.reclaimableCells === 0)}
                onClick={handleRunTrimForProcess}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-40"
              >
                <Scissors className="h-3.5 w-3.5" />
                {isRunningP2a01
                  ? 'Trimming...'
                  : inspection?.forProcess.reclaimableCells === 0
                  ? 'Already Trimmed'
                  : 'Trim Blank Rows Now'}
              </button>
            </div>
          </div>

          {/* P2A-02 */}
          <div className="flex flex-col justify-between rounded-lg border border-slate-200 p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-bold text-blue-700">P2A-02</span>
                <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                  Additive / Required Before P2A-05
                </span>
              </div>
              <h5 className="mt-1 text-sm font-semibold text-slate-900">
                Make SOA Self-Contained (Payee, Site &amp; Is One-Off)
              </h5>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Appends missing <code className="font-mono text-[11px]">Payee</code>, <code className="font-mono text-[11px]">Site</code>, and <code className="font-mono text-[11px]">Is One-Off</code> headers to <code className="font-mono text-[11px]">SOA</code> and backfills ONLY blank Payee &amp; Site cells from Online_Payment, IR_SiteSub, For_Process, RFP_Request, and LUT_Accnts.
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-100">
              <button
                type="button"
                disabled={!isFullAdmin || isRunningP2a02}
                onClick={handleRunBackfillSoa}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {isRunningP2a02 ? 'Backfilling SOA...' : 'Backfill SOA Payee & Site'}
              </button>
            </div>
          </div>

          {/* P2A-04 */}
          <div className="flex flex-col justify-between rounded-lg border border-amber-200 bg-amber-50/20 p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-bold text-amber-800">P2A-04</span>
                <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                  Schema Reduction · Backup First
                </span>
              </div>
              <h5 className="mt-1 text-sm font-semibold text-slate-900">
                Slim RFP_Request (32 → 18 Pure-Data Cols, Zero Formulas)
              </h5>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Flattens remaining formula cells and removes the 14 redundant formula/lookup columns. Keeps <code className="font-mono text-[11px]">Expected Ebanking</code>, <code className="font-mono text-[11px]">Biller</code>, <code className="font-mono text-[11px]">Developer</code>, and all core RFP/CV/Payment fields.
              </p>
              {inspection && inspection.rfpRequest.droppableColumnsPresent.length > 0 && (
                <p className="mt-2 text-[11px] text-amber-900">
                  <span className="font-semibold">Will remove ({inspection.rfpRequest.droppableColumnsPresent.length}):</span>{' '}
                  {inspection.rfpRequest.droppableColumnsPresent.join(', ')}
                </p>
              )}
            </div>
            <div className="mt-4 space-y-2.5 border-t border-amber-200/70 pt-3">
              {inspection?.rfpRequest.isAlreadyLean ? (
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  RFP_Request is already lean with zero formulas.
                </div>
              ) : (
                <>
                  <label className="flex items-start gap-2 text-[11px] text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={backupConfirmedRfp}
                      onChange={(e) => setBackupConfirmedRfp(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300"
                    />
                    <span>I made a Google Sheets backup copy of Utility Bill V2027.</span>
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={rfpPhrase}
                      onChange={(e) => setRfpPhrase(e.target.value)}
                      placeholder="Type SLIM RFP"
                      className="w-36 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs uppercase text-slate-900 focus:border-red-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={
                        !isFullAdmin ||
                        isRunningP2a04 ||
                        !backupConfirmedRfp ||
                        rfpPhrase.trim().toUpperCase() !== 'SLIM RFP'
                      }
                      onClick={handleRunSlimRfp}
                      className="inline-flex items-center gap-1.5 rounded-md bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-40"
                    >
                      <Database className="h-3.5 w-3.5" />
                      {isRunningP2a04 ? 'Slimming...' : 'Slim RFP_Request'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {/* P2A-05 */}
          <div className="flex flex-col justify-between rounded-lg border border-amber-200 bg-amber-50/20 p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-bold text-amber-800">P2A-05</span>
                <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900">
                  Schema Reduction · Run After P2A-02
                </span>
              </div>
              <h5 className="mt-1 text-sm font-semibold text-slate-900">
                Slim Online_Payment (Merge Source Fund &amp; Drop 6 Copied SOA Cols)
              </h5>
              <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                Merges <code className="font-mono text-[11px]">Channel / Source Fund</code> into <code className="font-mono text-[11px]">Source Fund</code> and removes the 6 duplicated SOA columns (<code className="font-mono text-[11px]">Type, Year, Month, Payee, Developer, Link</code>). Keeps all native Desk, Fee, Consolidation &amp; Override columns.
              </p>
              {inspection && inspection.onlinePayment.droppableColumnsPresent.length > 0 && (
                <p className="mt-2 text-[11px] text-amber-900">
                  <span className="font-semibold">Will remove ({inspection.onlinePayment.droppableColumnsPresent.length}):</span>{' '}
                  {inspection.onlinePayment.droppableColumnsPresent.join(', ')}
                </p>
              )}
            </div>
            <div className="mt-4 space-y-2.5 border-t border-amber-200/70 pt-3">
              {inspection?.onlinePayment.isAlreadyLean ? (
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="h-4 w-4" />
                  Online_Payment is already lean.
                </div>
              ) : !inspection?.soa.hasPayeeCol ? (
                <p className="text-[11px] font-semibold text-amber-800">
                  Locked: Run P2A-02 (Backfill SOA Payee &amp; Site) first so SOA stores Payee natively.
                </p>
              ) : (
                <>
                  <label className="flex items-start gap-2 text-[11px] text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={backupConfirmedOnline}
                      onChange={(e) => setBackupConfirmedOnline(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300"
                    />
                    <span>I made a Google Sheets backup copy of Utility Bill V2027.</span>
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={onlinePhrase}
                      onChange={(e) => setOnlinePhrase(e.target.value)}
                      placeholder="Type SLIM ONLINE"
                      className="w-36 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs uppercase text-slate-900 focus:border-red-600 focus:outline-none"
                    />
                    <button
                      type="button"
                      disabled={
                        !isFullAdmin ||
                        !canSlimOnline ||
                        isRunningP2a05 ||
                        !backupConfirmedOnline ||
                        onlinePhrase.trim().toUpperCase() !== 'SLIM ONLINE'
                      }
                      onClick={handleRunSlimOnline}
                      className="inline-flex items-center gap-1.5 rounded-md bg-red-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-800 disabled:opacity-40"
                    >
                      <Database className="h-3.5 w-3.5" />
                      {isRunningP2a05 ? 'Slimming...' : 'Slim Online_Payment'}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Phase 2C Pending Notice */}
        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 px-4 py-2.5 text-[11px] text-slate-600">
          <span className="font-semibold text-slate-800">Phase 2C Pending (Intentionally Untouched):</span>{' '}
          <code className="font-mono">Migrated_Bills_2026</code>, Transitory 2026 Cutover tools, and legacy <code className="font-mono">PRF_Outbound_Feed</code> tab retirement remain preserved until you explicitly initiate Phase 2C.
        </div>
      </div>
    </section>
  );
}
