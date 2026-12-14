import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowRight,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  FileDiff,
  FileSearch,
  Loader2,
  Lock,
  LockOpen,
  Play,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  ArchiveAuditMeta,
  applyHistoricalArchiveDelta,
  auditArchive2026Closeout,
  checkHistoricalArchiveChanges,
  commitHistoricalArchiveYear,
  executeArchive2026Closeout,
  inspectHistoricalArchiveSources,
  previewHistoricalArchiveYear,
  setHistoricalArchiveYearLock,
} from '../services/archiveService';
import { formatPesoDisplay } from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  ArchiveApplyDeltaResult,
  ArchiveChangeCheckResult,
  ArchiveCloseoutAuditResult,
  ArchiveCloseoutExecuteResult,
  ArchiveDeltaItem,
  ArchiveSourceInspection,
  ArchiveYearCommitResult,
  ArchiveYearPreview,
  HISTORICAL_ARCHIVE_SPREADSHEET_ID,
} from '../types/archive';
import { LegacyFeeAllocationMode } from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import { exportRowsToCsv, formatDisplayDate } from '../utils/billingUi';

type SubTabKey = 'discover' | 'delta' | 'closeout';
type DiffCategory = 'all' | 'added' | 'modified' | 'status' | 'removed';

interface HistoricalArchiveMigrationPanelProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  isFullAdmin: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
}

const ARCHIVE_SHEET_URL = `https://docs.google.com/spreadsheets/d/${HISTORICAL_ARCHIVE_SPREADSHEET_ID}/edit`;

const MONTH_ORDER = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function formatPeso(value: number): string {
  const num = Number.isFinite(value) ? value : 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}₱${Math.abs(num).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function buildAuditMeta(user: PortalUser, reason: string): ArchiveAuditMeta {
  return {
    actorUsername: user.username,
    actorName: user.fullName || user.username,
    actorRole: user.accessLevel,
    sourceModule: 'Admin Console · Historical Archive ETL',
    reason,
  };
}

function getStatusBadgeClass(status: string): string {
  switch (status) {
    case 'Closed_Out':
      return 'text-emerald-700 font-semibold';
    case 'Locked':
      return 'text-slate-700 font-semibold';
    case 'Active_Moving':
      return 'text-amber-700 font-semibold';
    case 'Unlocked':
      return 'text-blue-700 font-semibold';
    default:
      return 'text-slate-500';
  }
}

export function HistoricalArchiveMigrationPanel({
  currentUser,
  dbConfig,
  isFullAdmin,
  onRequestConfirm,
}: HistoricalArchiveMigrationPanelProps) {
  const [subTab, setSubTab] = useState<SubTabKey>('discover');
  const [feeAllocationMode, setFeeAllocationMode] =
    useState<LegacyFeeAllocationMode>('EQUAL_SPLIT');

  // Shared status messages
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Sub-tab 1: Discover & Migrate Years
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspection, setInspection] = useState<ArchiveSourceInspection | null>(null);
  const [selectedYears, setSelectedYears] = useState<string[]>([]);
  const [previewingYear, setPreviewingYear] = useState<string | null>(null);
  const [yearPreview, setYearPreview] = useState<ArchiveYearPreview | null>(null);
  const [committingYear, setCommittingYear] = useState<string | null>(null);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [lastCommitResult, setLastCommitResult] = useState<ArchiveYearCommitResult | null>(null);
  const [togglingLockYear, setTogglingLockYear] = useState<string | null>(null);

  // Sub-tab 2: Change Checker & Delta Sync
  const [deltaYear, setDeltaYear] = useState<string>('2026');
  const [isCheckingDelta, setIsCheckingDelta] = useState(false);
  const [deltaCheck, setDeltaCheck] = useState<ArchiveChangeCheckResult | null>(null);
  const [diffCategory, setDiffCategory] = useState<DiffCategory>('all');
  const [isApplyingDelta, setIsApplyingDelta] = useState(false);
  const [lastDeltaApplied, setLastDeltaApplied] = useState<ArchiveApplyDeltaResult | null>(null);

  // Sub-tab 3: 2026 Closeout Sweep
  const [isAuditingCloseout, setIsAuditingCloseout] = useState(false);
  const [closeoutAudit, setCloseoutAudit] = useState<ArchiveCloseoutAuditResult | null>(null);
  const [closeoutPhrase, setCloseoutPhrase] = useState('');
  const [isExecutingCloseout, setIsExecutingCloseout] = useState(false);
  const [closeoutResult, setCloseoutResult] = useState<ArchiveCloseoutExecuteResult | null>(null);

  const availableYears = useMemo(() => {
    if (inspection?.years?.length) {
      return inspection.years.map((y) => y.year);
    }
    return ['2026', '2025', '2024', '2023', '2022'];
  }, [inspection]);

  const clearBanners = () => {
    setErrorMessage(null);
    setSuccessMessage(null);
  };

  // --- Sub-tab 1 Handlers ---
  const handleInspectSources = async () => {
    clearBanners();
    setIsInspecting(true);
    try {
      const data = await inspectHistoricalArchiveSources(dbConfig);
      setInspection(data);
      const defaultSelect = data.years
        .filter((y) => y.archiveStatus !== 'Locked' && y.archiveStatus !== 'Closed_Out')
        .map((y) => y.year);
      setSelectedYears(defaultSelect);
      if (data.years.some((y) => y.year === '2026')) {
        setDeltaYear('2026');
      } else if (data.years.length > 0) {
        setDeltaYear(data.years[data.years.length - 1].year);
      }
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to inspect Historical Archive sources.'
      );
    } finally {
      setIsInspecting(false);
    }
  };

  const handleToggleSelectYear = (yr: string) => {
    setSelectedYears((prev) =>
      prev.includes(yr) ? prev.filter((item) => item !== yr) : [...prev, yr].sort()
    );
  };

  const handlePreviewYear = async (yr: string) => {
    clearBanners();
    setPreviewingYear(yr);
    try {
      const data = await previewHistoricalArchiveYear(dbConfig, yr, feeAllocationMode);
      setYearPreview(data);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : `Failed to preview Archive_${yr}.`
      );
    } finally {
      setPreviewingYear(null);
    }
  };

  const executeCommitSingleYear = async (yr: string) => {
    clearBanners();
    setCommittingYear(yr);
    try {
      const res = await commitHistoricalArchiveYear(
        dbConfig,
        yr,
        buildAuditMeta(currentUser, `Commit historical archive tab Archive_${yr}`),
        feeAllocationMode
      );
      setLastCommitResult(res);
      setSuccessMessage(
        `Archive_${yr} committed: ${res.rowCount.toLocaleString()} rows · ${formatPeso(
          res.totalAmount
        )} total amount (${res.matchedAccntIdCount.toLocaleString()} linked to AccntID).${
          res.auditWarning ? ` Note: ${res.auditWarning}` : ''
        }`
      );
      const refreshed = await inspectHistoricalArchiveSources(dbConfig);
      setInspection(refreshed);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : `Failed to commit Archive_${yr}.`
      );
    } finally {
      setCommittingYear(null);
    }
  };

  const handleCommitYearClick = (yr: string) => {
    if (!isFullAdmin) return;
    onRequestConfirm({
      title: `Commit Archive_${yr} to Historical Archive?`,
      description: `This will write flattened zero-formula records for ${yr} into Archive_${yr} inside the dedicated Historical Archive workbook (1JFx...4mc) and update _Archive_Manifest. Legacy source tabs remain strictly read-only.`,
      confirmLabel: `Commit Archive_${yr}`,
      tone: 'primary',
      onConfirm: async () => {
        await executeCommitSingleYear(yr);
      },
    });
  };

  const handleCommitSelectedYears = () => {
    if (!isFullAdmin || selectedYears.length === 0) return;
    const unlockedSelected = selectedYears.filter((yr) => {
      const row = inspection?.years.find((y) => y.year === yr);
      return !row || (row.archiveStatus !== 'Locked' && row.archiveStatus !== 'Closed_Out');
    });
    if (unlockedSelected.length === 0) {
      setErrorMessage('All selected years are Locked or Closed Out. Unlock a year first to re-commit.');
      return;
    }
    onRequestConfirm({
      title: `Commit ${unlockedSelected.length} Archive Year(s)?`,
      description: `Years to extract and write sequentially: ${unlockedSelected.join(
        ', '
      )}. Each year writes cleanly to its own Archive_YYYY tab to avoid Apps Script timeouts.`,
      confirmLabel: 'Run Sequential Commit',
      tone: 'primary',
      onConfirm: async () => {
        clearBanners();
        let totalRows = 0;
        const committedList: string[] = [];
        for (let i = 0; i < unlockedSelected.length; i++) {
          const yr = unlockedSelected[i];
          setCommittingYear(yr);
          setBatchProgress(`Committing Archive_${yr} (${i + 1} of ${unlockedSelected.length})…`);
          try {
            const res = await commitHistoricalArchiveYear(
              dbConfig,
              yr,
              buildAuditMeta(currentUser, `Batch commit historical archive tab Archive_${yr}`),
              feeAllocationMode
            );
            totalRows += res.rowCount;
            committedList.push(yr);
            setLastCommitResult(res);
          } catch (err) {
            setErrorMessage(
              `Stopped on Archive_${yr}: ${
                err instanceof Error ? err.message : 'Commit failed.'
              }`
            );
            break;
          }
        }
        setCommittingYear(null);
        setBatchProgress(null);
        if (committedList.length > 0) {
          setSuccessMessage(
            `Committed ${committedList.length} year(s) (${committedList.join(
              ', '
            )}) · ${totalRows.toLocaleString()} total archived rows written.`
          );
          try {
            const refreshed = await inspectHistoricalArchiveSources(dbConfig);
            setInspection(refreshed);
          } catch {
            // ignore refresh error
          }
        }
      },
    });
  };

  const handleToggleLockYear = (yr: string, currentlyLocked: boolean) => {
    if (!isFullAdmin) return;
    const nextLock = !currentlyLocked;
    onRequestConfirm({
      title: nextLock ? `Lock Archive_${yr}?` : `Unlock Archive_${yr}?`,
      description: nextLock
        ? `Locking Archive_${yr} prevents accidental overwrites or delta edits until explicitly unlocked.`
        : `Unlocking Archive_${yr} allows delta updates or re-commits from the source workbook.`,
      confirmLabel: nextLock ? `Lock ${yr}` : `Unlock ${yr}`,
      tone: nextLock ? 'primary' : 'danger',
      onConfirm: async () => {
        clearBanners();
        setTogglingLockYear(yr);
        try {
          await setHistoricalArchiveYearLock(
            dbConfig,
            yr,
            nextLock,
            buildAuditMeta(
              currentUser,
              `${nextLock ? 'Lock' : 'Unlock'} historical archive tab Archive_${yr}`
            )
          );
          setSuccessMessage(
            `Archive_${yr} is now ${nextLock ? 'Locked' : 'Unlocked'}.`
          );
          const refreshed = await inspectHistoricalArchiveSources(dbConfig);
          setInspection(refreshed);
        } catch (err) {
          setErrorMessage(
            err instanceof Error ? err.message : `Failed to update lock for Archive_${yr}.`
          );
        } finally {
          setTogglingLockYear(null);
        }
      },
    });
  };

  // --- Sub-tab 2 Handlers ---
  const handleCheckChanges = async () => {
    clearBanners();
    setIsCheckingDelta(true);
    setLastDeltaApplied(null);
    try {
      const res = await checkHistoricalArchiveChanges(dbConfig, deltaYear, feeAllocationMode);
      setDeltaCheck(res);
      setDiffCategory('all');
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : `Failed to check changes for Archive_${deltaYear}.`
      );
    } finally {
      setIsCheckingDelta(false);
    }
  };

  const visibleDeltaItems = useMemo(() => {
    if (!deltaCheck) return [] as Array<ArchiveDeltaItem & { kind: DiffCategory }>;
    const list: Array<ArchiveDeltaItem & { kind: DiffCategory }> = [];
    if (diffCategory === 'all' || diffCategory === 'added') {
      deltaCheck.addedPreview.forEach((item) => list.push({ ...item, kind: 'added' }));
    }
    if (diffCategory === 'all' || diffCategory === 'modified') {
      deltaCheck.modifiedPreview.forEach((item) => list.push({ ...item, kind: 'modified' }));
    }
    if (diffCategory === 'all' || diffCategory === 'status') {
      deltaCheck.statusUpdatesPreview.forEach((item) => list.push({ ...item, kind: 'status' }));
    }
    if (diffCategory === 'all' || diffCategory === 'removed') {
      deltaCheck.removedInSourcePreview.forEach((item) => list.push({ ...item, kind: 'removed' }));
    }
    return list;
  }, [deltaCheck, diffCategory]);

  const handleExportDiffCsv = () => {
    if (!deltaCheck) return;
    const headers = [
      'Change Type',
      'Record Key',
      'Row Index',
      'Account No',
      'AccntID',
      'Month',
      'Biller',
      'Developer',
      'RFP No',
      'Amount',
      'CV Number',
      'Status',
      'Field Diffs (Before -> After)',
    ];
    const rows: Array<Array<string | number>> = [];
    const pushItems = (label: string, items: ArchiveDeltaItem[]) => {
      items.forEach((item) => {
        const diffSummary = (item.diffs || [])
          .map((d) => `${d.field}: ${d.before || '—'} -> ${d.after || '—'}`)
          .join(' | ');
        rows.push([
          label,
          item.recordKey,
          item.rowIndex ?? '',
          item.accountNo,
          item.accntId || '',
          item.month,
          item.biller || '',
          item.developer || '',
          item.rfpNo,
          item.amount,
          item.cvNumber || '',
          item.status,
          diffSummary,
        ]);
      });
    };
    pushItems('Added', deltaCheck.addedPreview);
    pushItems('Modified', deltaCheck.modifiedPreview);
    pushItems('Status Update', deltaCheck.statusUpdatesPreview);
    pushItems('Removed in Source', deltaCheck.removedInSourcePreview);
    exportRowsToCsv(`archive_${deltaCheck.year}_change_diff.csv`, headers, rows);
  };

  const handleApplyDeltaClick = () => {
    if (!isFullAdmin || !deltaCheck) return;
    const pendingWrites =
      deltaCheck.addedCount + deltaCheck.modifiedCount + deltaCheck.statusUpdatesCount;
    if (pendingWrites === 0) {
      setSuccessMessage(`Archive_${deltaCheck.year} is already up to date — no delta rows to apply.`);
      return;
    }
    onRequestConfirm({
      title: `Apply ${pendingWrites} Delta Update(s) to Archive_${deltaCheck.year}?`,
      description: `This will append ${deltaCheck.addedCount} new row(s) and update ${
        deltaCheck.modifiedCount + deltaCheck.statusUpdatesCount
      } changed row(s) in Archive_${deltaCheck.year}. Rows missing from source (${
        deltaCheck.removedInSourceCount
      }) are never hard-deleted.`,
      confirmLabel: 'Apply Delta Updates',
      tone: 'primary',
      onConfirm: async () => {
        clearBanners();
        setIsApplyingDelta(true);
        try {
          const res = await applyHistoricalArchiveDelta(
            dbConfig,
            deltaCheck.year,
            buildAuditMeta(
              currentUser,
              `Apply moving-data delta sync to Archive_${deltaCheck.year}`
            ),
            feeAllocationMode
          );
          setLastDeltaApplied(res);
          setSuccessMessage(
            `Delta applied to Archive_${res.year}: +${res.addedCount} added, ${res.modifiedCount} modified, ${res.statusUpdatesCount} status updates · Final count: ${res.finalRowCount.toLocaleString()} rows.`
          );
          const recheck = await checkHistoricalArchiveChanges(
            dbConfig,
            res.year,
            feeAllocationMode
          );
          setDeltaCheck(recheck);
        } catch (err) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to apply delta updates.'
          );
        } finally {
          setIsApplyingDelta(false);
        }
      },
    });
  };

  // --- Sub-tab 3 Handlers ---
  const handleAuditCloseout2026 = async () => {
    clearBanners();
    setIsAuditingCloseout(true);
    setCloseoutResult(null);
    try {
      const res = await auditArchive2026Closeout(dbConfig, feeAllocationMode);
      setCloseoutAudit(res);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to audit 2026 Closeout readiness.'
      );
    } finally {
      setIsAuditingCloseout(false);
    }
  };

  const handleExecuteCloseout2026 = () => {
    if (!isFullAdmin || closeoutPhrase.trim().toUpperCase() !== 'CLOSEOUT 2026 ARCHIVE') return;
    onRequestConfirm({
      title: 'Execute 2026 Closeout Sweep & Seal Archive_2026?',
      description:
        'All remaining un-migrated 2026 rows will be swept into Archive_2026 with status Closed_Unmigrated_2026, promoted live rows remain deduplicated, and Archive_2026 will be sealed as Closed_Out.',
      confirmLabel: 'Sweep & Seal 2026 Archive',
      tone: 'danger',
      onConfirm: async () => {
        clearBanners();
        setIsExecutingCloseout(true);
        try {
          const res = await executeArchive2026Closeout(
            dbConfig,
            closeoutPhrase.trim().toUpperCase(),
            buildAuditMeta(
              currentUser,
              'Final 2026 Closeout Sweep and Seal of Archive_2026'
            ),
            feeAllocationMode
          );
          setCloseoutResult(res);
          setCloseoutPhrase('');
          setSuccessMessage(
            `2026 Closeout Complete: ${res.sweptUnmigratedCount.toLocaleString()} un-migrated row(s) swept, ${res.updatedCount.toLocaleString()} updated · Archive_2026 sealed (${res.finalRowCount.toLocaleString()} total rows).`
          );
          const refreshedAudit = await auditArchive2026Closeout(dbConfig, feeAllocationMode);
          setCloseoutAudit(refreshedAudit);
        } catch (err) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Failed to execute 2026 Closeout Sweep.'
          );
        } finally {
          setIsExecutingCloseout(false);
        }
      },
    });
  };

  return (
    <div className="rounded-lg border border-slate-200 bg-white">
      {/* Header */}
      <div className="flex flex-col justify-between gap-4 border-b border-slate-200 px-6 py-5 lg:flex-row lg:items-center">
        <div>
          <div className="flex items-center gap-2">
            <Archive className="h-4.5 w-4.5 text-blue-700" />
            <h3 className="text-base font-semibold text-slate-900">
              Historical Archive Migration, Change Checker &amp; 2026 Closeout
            </h3>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Dedicated multi-year historical archive workbook (
            <a
              href={ARCHIVE_SHEET_URL}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-mono text-blue-700 hover:underline"
            >
              1JFx...4mc
              <ExternalLink className="h-3 w-3" />
            </a>
            ) · One zero-formula <span className="font-mono">Archive_YYYY</span> tab per year ·
            Pre-2026 from <span className="font-mono">Database</span>, 2026 hybrid merge (
            <span className="font-mono">RFP_Request + CV_OR + Database gaps</span>).
          </p>
        </div>

        {/* Fee allocation selector */}
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs font-medium text-slate-600" htmlFor="archive-fee-mode">
            2026 Fee Split:
          </label>
          <select
            id="archive-fee-mode"
            value={feeAllocationMode}
            onChange={(e) => setFeeAllocationMode(e.target.value as LegacyFeeAllocationMode)}
            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
          >
            <option value="EQUAL_SPLIT">Equal Split (Multi-Account RFPs)</option>
            <option value="PRIMARY_ACCOUNT">Primary Account Only</option>
          </select>
        </div>
      </div>

      {/* Sub-navigation tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50/70 px-6 py-2.5">
        <button
          type="button"
          onClick={() => {
            clearBanners();
            setSubTab('discover');
          }}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            subTab === 'discover'
              ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <Database className="h-3.5 w-3.5" />
          1. Discover &amp; Migrate Years
        </button>
        <button
          type="button"
          onClick={() => {
            clearBanners();
            setSubTab('delta');
          }}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            subTab === 'delta'
              ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileDiff className="h-3.5 w-3.5" />
          2. Change Checker &amp; Delta Sync
        </button>
        <button
          type="button"
          onClick={() => {
            clearBanners();
            setSubTab('closeout');
          }}
          className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
            subTab === 'closeout'
              ? 'bg-white text-slate-900 shadow-xs ring-1 ring-slate-200'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <ShieldCheck className="h-3.5 w-3.5" />
          3. 2026 Closeout Sweep
        </button>
      </div>

      {/* Feedback banners */}
      {(errorMessage || successMessage || batchProgress) && (
        <div className="space-y-2 border-b border-slate-100 px-6 py-3">
          {batchProgress && (
            <div className="flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-800">
              <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
              <span>{batchProgress}</span>
            </div>
          )}
          {errorMessage && (
            <div className="flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}
          {successMessage && (
            <div className="flex items-start gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{successMessage}</span>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 1: DISCOVER & MIGRATE YEARS */}
      {subTab === 'discover' && (
        <div className="space-y-5 p-6">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="text-xs text-slate-600">
              Scans <span className="font-mono text-slate-800">POWER WATER BILLS!Database</span>{' '}
              column headers, <span className="font-mono text-slate-800">RFP_Request</span>,{' '}
              <span className="font-mono text-slate-800">Migrated_Bills_2026</span>, and existing{' '}
              <span className="font-mono text-slate-800">_Archive_Manifest</span>.
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleInspectSources()}
                disabled={isInspecting || Boolean(committingYear)}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap shrink-0"
              >
                {isInspecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <FileSearch className="h-3.5 w-3.5" />
                )}
                {isInspecting ? 'Inspecting…' : 'Inspect Sources & Archive'}
              </button>

              {isFullAdmin && inspection && selectedYears.length > 0 && (
                <button
                  type="button"
                  onClick={handleCommitSelectedYears}
                  disabled={Boolean(committingYear)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap shrink-0"
                >
                  {committingYear ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Play className="h-3.5 w-3.5" />
                  )}
                  Commit Selected ({selectedYears.length})
                </button>
              )}
            </div>
          </div>

          {!inspection ? (
            <div className="rounded-md border border-dashed border-slate-300 bg-slate-50/60 px-6 py-10 text-center">
              <p className="text-sm font-medium text-slate-800">
                Inspect source workbooks to discover available archive years
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Read-only scan checks Database wide columns (2022–2026+), RFP_Request rows, and
                existing Archive_YYYY tabs in 1JFx...4mc.
              </p>
            </div>
          ) : (
            <>
              {/* Source Metadata Strip (flat typography, zero pills) */}
              <div className="grid grid-cols-2 gap-4 border-y border-slate-200 py-3.5 text-xs md:grid-cols-4">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Legacy Database
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {inspection.databaseAccountRows.toLocaleString()} accts ·{' '}
                    {inspection.databaseTotalColumns.toLocaleString()} cols
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Legacy RFP_Request
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {inspection.rfpRequestRows.toLocaleString()} rows · CV_OR{' '}
                    {inspection.cvOrFound ? 'Linked' : 'Missing'}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Migrated_Bills_2026
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {inspection.migrated2026Stats.total.toLocaleString()} total ·{' '}
                    {inspection.migrated2026Stats.migratedToLive.toLocaleString()} live
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Master AccntID Map
                  </div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums text-slate-900">
                    {inspection.masterAccountKeysCount.toLocaleString()} account keys
                  </div>
                </div>
              </div>

              {/* Discovered Years Table */}
              <div className="overflow-x-auto rounded-md border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="w-9 px-3 py-2.5 text-center">Sel</th>
                      <th className="px-3 py-2.5">Year / Tab</th>
                      <th className="px-3 py-2.5">Extraction Strategy</th>
                      <th className="px-3 py-2.5">Detected Months</th>
                      <th className="px-3 py-2.5">Status</th>
                      <th className="px-3 py-2.5 text-right">Archived Rows</th>
                      <th className="px-3 py-2.5 text-right">Archived Total</th>
                      <th className="px-3 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {inspection.years.map((yr) => {
                      const isLocked =
                        yr.archiveStatus === 'Locked' || yr.archiveStatus === 'Closed_Out';
                      const checked = selectedYears.includes(yr.year);
                      const isBusy =
                        previewingYear === yr.year ||
                        committingYear === yr.year ||
                        togglingLockYear === yr.year;
                      return (
                        <tr key={yr.year} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={isLocked || !isFullAdmin}
                              onChange={() => handleToggleSelectYear(yr.year)}
                              aria-label={`Select ${yr.year} for archive commit`}
                              className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 accent-blue-700 disabled:opacity-40"
                            />
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-mono font-semibold text-slate-900">
                              {yr.archiveTabName}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {yr.lastSyncedAt
                                ? `Synced ${formatDisplayDate(yr.lastSyncedAt)}`
                                : 'Not yet archived'}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-slate-700">
                            <div>{yr.sourceStrategy}</div>
                            {yr.databaseDetectedFields.length > 0 && (
                              <div className="mt-0.5 text-[11px] text-slate-500">
                                Fields: {yr.databaseDetectedFields.slice(0, 5).join(', ')}
                                {yr.databaseDetectedFields.length > 5
                                  ? ` +${yr.databaseDetectedFields.length - 5}`
                                  : ''}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600">
                            {yr.databaseMonths.length > 0
                              ? `${yr.databaseMonths.length} mo (${yr.databaseMonths[0].slice(
                                  0,
                                  3
                                )}–${yr.databaseMonths[yr.databaseMonths.length - 1].slice(0, 3)})`
                              : 'RFP / Hybrid'}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className={getStatusBadgeClass(yr.archiveStatus)}>
                              {yr.archiveStatus.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800">
                            {yr.archiveRowCount.toLocaleString()}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums text-slate-800">
                            {yr.archiveTotalAmount > 0 ? formatPeso(yr.archiveTotalAmount) : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => void handlePreviewYear(yr.year)}
                                disabled={isBusy}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
                              >
                                {previewingYear === yr.year ? 'Loading…' : 'Preview'}
                              </button>
                              {isFullAdmin && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleCommitYearClick(yr.year)}
                                    disabled={isBusy || isLocked}
                                    className="rounded bg-blue-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-800 disabled:bg-slate-200 disabled:text-slate-500 whitespace-nowrap shrink-0"
                                  >
                                    {committingYear === yr.year ? 'Writing…' : 'Commit'}
                                  </button>
                                  {yr.archiveExists && (
                                    <button
                                      type="button"
                                      onClick={() => handleToggleLockYear(yr.year, isLocked)}
                                      disabled={isBusy}
                                      title={isLocked ? 'Unlock year tab' : 'Lock year tab'}
                                      className="inline-flex items-center rounded border border-slate-300 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                                    >
                                      {isLocked ? (
                                        <LockOpen className="h-3.5 w-3.5" />
                                      ) : (
                                        <Lock className="h-3.5 w-3.5" />
                                      )}
                                    </button>
                                  )}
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

              {/* Year Dry-Run Preview Section */}
              {yearPreview && (
                <div className="space-y-4 border-t border-slate-200 pt-5">
                  <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-center">
                    <div>
                      <h4 className="text-sm font-semibold text-slate-900">
                        Dry-Run Preview · {yearPreview.tabName}
                      </h4>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {yearPreview.rowCount.toLocaleString()} flattened rows ·{' '}
                        {formatPeso(yearPreview.totalAmount)} Bill Amount ·{' '}
                        {formatPeso(yearPreview.totalRfpAmount)} RFP Amount ·{' '}
                        {yearPreview.matchedAccntIdCount.toLocaleString()} matched to Master{' '}
                        <span className="font-mono">AccntID</span>
                      </p>
                    </div>
                    <div className="text-xs text-slate-500 font-mono tabular-nums">
                      DB: {yearPreview.sourceCounts.database} · RFP: {yearPreview.sourceCounts.rfp}{' '}
                      · DB Gaps: {yearPreview.sourceCounts.databaseGap} · Live 2027:{' '}
                      {yearPreview.sourceCounts.promotedToLive}
                    </div>
                  </div>

                  {/* Monthly checksum strip */}
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-6 lg:grid-cols-12">
                    {MONTH_ORDER.map((mo) => {
                      const val = yearPreview.monthlyTotals[mo] || 0;
                      return (
                        <div
                          key={mo}
                          className="rounded border border-slate-200 bg-slate-50/70 px-2 py-1.5 text-right"
                        >
                          <div className="text-[10px] font-medium uppercase text-slate-500">
                            {mo.slice(0, 3)}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] font-semibold tabular-nums text-slate-800">
                            {val > 0
                              ? val >= 1_000_000
                                ? `₱${(val / 1_000_000).toFixed(2)}M`
                                : `₱${Math.round(val).toLocaleString()}`
                              : '—'}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Sample 15 rows */}
                  <div className="overflow-x-auto rounded-md border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Account No</th>
                          <th className="px-3 py-2">AccntID</th>
                          <th className="px-3 py-2">Month</th>
                          <th className="px-3 py-2">Biller / Site</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                          <th className="px-3 py-2">RFP / CV</th>
                          <th className="px-3 py-2">Status / Origin</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {yearPreview.sampleRows.map((row) => (
                          <tr key={row.recordKey} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2 font-mono text-slate-900">
                              {row.accountNo}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-600">
                              {row.accntId || '—'}
                            </td>
                            <td className="px-3 py-2 text-slate-700">{row.month || '—'}</td>
                            <td className="px-3 py-2 text-slate-700">
                              <div className="font-medium text-slate-900">
                                {row.biller || '—'}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {row.site || row.developer || '—'}
                              </div>
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                              {row.amount ? formatPesoDisplay(row.amount) : '—'}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-700">
                              <div>{row.rfpNo || '—'}</div>
                              <div className="text-slate-500">{row.cvNumber || ''}</div>
                            </td>
                            <td className="px-3 py-2 text-[11px]">
                              <div className="font-medium text-slate-800">{row.status}</div>
                              <div className="font-mono text-slate-500">{row.sourceOrigin}</div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {lastCommitResult && (
                <div className="border-t border-slate-100 pt-3 text-xs text-slate-500">
                  Last commit: <span className="font-mono text-slate-800">{lastCommitResult.tabName}</span>{' '}
                  · {lastCommitResult.rowCount.toLocaleString()} rows written · Status:{' '}
                  <span className="font-medium text-slate-800">
                    {lastCommitResult.manifestEntry.status}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* SUB-TAB 2: CHANGE CHECKER & DELTA SYNC */}
      {subTab === 'delta' && (
        <div className="space-y-5 p-6">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex flex-wrap items-center gap-2.5">
              <label htmlFor="delta-year-select" className="text-xs font-medium text-slate-700">
                Archive Year to Check:
              </label>
              <select
                id="delta-year-select"
                value={deltaYear}
                onChange={(e) => {
                  setDeltaYear(e.target.value);
                  setDeltaCheck(null);
                  setLastDeltaApplied(null);
                }}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs font-medium text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
              >
                {availableYears.map((yr) => (
                  <option key={yr} value={yr}>
                    Archive_{yr}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => void handleCheckChanges()}
                disabled={isCheckingDelta || isApplyingDelta}
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap shrink-0"
              >
                {isCheckingDelta ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                {isCheckingDelta ? 'Comparing…' : 'Check for Changes'}
              </button>
            </div>

            {deltaCheck && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportDiffCsv}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export Diff CSV
                </button>
                {isFullAdmin && (
                  <button
                    type="button"
                    onClick={handleApplyDeltaClick}
                    disabled={
                      isApplyingDelta ||
                      deltaCheck.addedCount +
                        deltaCheck.modifiedCount +
                        deltaCheck.statusUpdatesCount ===
                        0
                    }
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:bg-slate-200 disabled:text-slate-500 whitespace-nowrap shrink-0"
                  >
                    {isApplyingDelta ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="h-3.5 w-3.5" />
                    )}
                    {isApplyingDelta ? 'Applying Delta…' : 'Apply Delta Updates'}
                  </button>
                )}
              </div>
            )}
          </div>

          {!deltaCheck ? (
            <div className="rounded-md border border-dashed border-slate-300 bg-slate-50/60 px-6 py-10 text-center">
              <p className="text-sm font-medium text-slate-800">
                Compare moving source data against Archive_{deltaYear}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Read-only hash &amp; field-level diff detects newly added rows, edited amounts/CVs,
                and 2026 rows promoted to live 2027 without modifying the archive until you apply.
              </p>
            </div>
          ) : (
            <>
              {/* Delta Summary Strip */}
              <div className="grid grid-cols-2 gap-3 border-y border-slate-200 py-3.5 sm:grid-cols-5">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Added
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-700">
                    +{deltaCheck.addedCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Modified
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-amber-700">
                    {deltaCheck.modifiedCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Status Updates
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-blue-700">
                    {deltaCheck.statusUpdatesCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Removed in Source
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-rose-700">
                    {deltaCheck.removedInSourceCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Unchanged
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-700">
                    {deltaCheck.unchangedCount.toLocaleString()}
                  </div>
                </div>
              </div>

              {/* Filter segments */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {(
                    [
                      ['all', `All Changes (${visibleDeltaItems.length})`],
                      ['added', `Added (${deltaCheck.addedCount})`],
                      ['modified', `Modified (${deltaCheck.modifiedCount})`],
                      ['status', `Status (${deltaCheck.statusUpdatesCount})`],
                      ['removed', `Removed in Source (${deltaCheck.removedInSourceCount})`],
                    ] as Array<[DiffCategory, string]>
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setDiffCategory(key)}
                      className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                        diffCategory === key
                          ? 'bg-slate-900 text-white'
                          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  Existing: {deltaCheck.existingCount.toLocaleString()} · Fresh Source:{' '}
                  {deltaCheck.freshCount.toLocaleString()}
                </span>
              </div>

              {/* Diff table */}
              {visibleDeltaItems.length === 0 ? (
                <div className="rounded-md border border-emerald-200 bg-emerald-50/70 px-5 py-6 text-center text-xs text-emerald-800">
                  No differences detected in this category. Archive_{deltaCheck.year} matches the
                  current source data.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-md border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-3 py-2">Change</th>
                        <th className="px-3 py-2">Account / Month</th>
                        <th className="px-3 py-2">Biller / RFP</th>
                        <th className="px-3 py-2 text-right">Amount</th>
                        <th className="px-3 py-2">Field Changes (Before → After)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {visibleDeltaItems.map((item) => (
                        <tr key={`${item.kind}-${item.recordKey}`} className="hover:bg-slate-50/70">
                          <td className="px-3 py-2 align-top">
                            <span
                              className={`text-[11px] font-semibold uppercase ${
                                item.kind === 'added'
                                  ? 'text-emerald-700'
                                  : item.kind === 'modified'
                                  ? 'text-amber-700'
                                  : item.kind === 'status'
                                  ? 'text-blue-700'
                                  : 'text-rose-700'
                              }`}
                            >
                              {item.kind === 'status'
                                ? 'Status'
                                : item.kind === 'removed'
                                ? 'Missing'
                                : item.kind}
                            </span>
                            {item.rowIndex ? (
                              <div className="font-mono text-[10px] text-slate-400">
                                Row {item.rowIndex}
                              </div>
                            ) : null}
                          </td>
                          <td className="px-3 py-2 align-top">
                            <div className="font-mono font-medium text-slate-900">
                              {item.accountNo}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {item.month || '—'}
                              {item.accntId ? ` · ${item.accntId}` : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2 align-top">
                            <div className="text-slate-800">{item.biller || '—'}</div>
                            <div className="font-mono text-[11px] text-slate-500">
                              {item.rfpNo || item.sourceOrigin || '—'}
                            </div>
                          </td>
                          <td className="px-3 py-2 align-top text-right font-mono tabular-nums text-slate-900">
                            {item.amount ? formatPesoDisplay(item.amount) : '—'}
                          </td>
                          <td className="px-3 py-2 align-top">
                            {item.diffs && item.diffs.length > 0 ? (
                              <div className="space-y-1">
                                {item.diffs.map((d, idx) => (
                                  <div
                                    key={`${item.recordKey}-${d.field}-${idx}`}
                                    className="flex flex-wrap items-center gap-1.5 text-[11px]"
                                  >
                                    <span className="font-medium text-slate-700">{d.field}:</span>
                                    <span className="font-mono text-rose-700 line-through">
                                      {d.before || '—'}
                                    </span>
                                    <ArrowRight className="h-3 w-3 text-slate-400 shrink-0" />
                                    <span className="font-mono font-medium text-emerald-700">
                                      {d.after || '—'}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-[11px] text-slate-500">
                                {item.kind === 'added'
                                  ? `New row (${item.status})`
                                  : item.kind === 'removed'
                                  ? 'No longer in source (retained safely in archive)'
                                  : item.status}
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {lastDeltaApplied && (
                <div className="text-xs text-slate-500">
                  Last delta sync applied to{' '}
                  <span className="font-mono text-slate-800">{lastDeltaApplied.tabName}</span> ·
                  Final row count:{' '}
                  <span className="font-mono font-semibold tabular-nums text-slate-800">
                    {lastDeltaApplied.finalRowCount.toLocaleString()}
                  </span>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* SUB-TAB 3: 2026 CLOSEOUT SWEEP */}
      {subTab === 'closeout' && (
        <div className="space-y-5 p-6">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="max-w-2xl text-xs leading-relaxed text-slate-600">
              When you finish closing out the 2026 migration, run this sweep to archive every
              remaining un-migrated 2026 bill into <span className="font-mono">Archive_2026</span>{' '}
              (tagging promoted live 2027 rows so they never double-count) and seal{' '}
              <span className="font-mono">Archive_2026</span> as{' '}
              <span className="font-mono font-semibold text-emerald-700">Closed_Out</span>.
            </div>
            <button
              type="button"
              onClick={() => void handleAuditCloseout2026()}
              disabled={isAuditingCloseout || isExecutingCloseout}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap shrink-0"
            >
              {isAuditingCloseout ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <FileSearch className="h-3.5 w-3.5" />
              )}
              {isAuditingCloseout ? 'Auditing 2026…' : 'Run 2026 Closeout Audit'}
            </button>
          </div>

          {!closeoutAudit ? (
            <div className="rounded-md border border-dashed border-slate-300 bg-slate-50/60 px-6 py-10 text-center">
              <p className="text-sm font-medium text-slate-800">
                Run the read-only 2026 Closeout Audit first
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Audits every 2026 row across RFP_Request, Database, Migrated_Bills_2026, and
                Archive_2026 before sweeping un-migrated records.
              </p>
            </div>
          ) : (
            <>
              {closeoutAudit.alreadyClosedOut && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
                  <ShieldCheck className="h-4 w-4 shrink-0" />
                  <span>
                    Archive_2026 is currently sealed as <strong>Closed_Out</strong>. Unlock it in
                    Tab 1 if you ever need to re-run a sweep.
                  </span>
                </div>
              )}

              {/* Audit Metrics */}
              <div className="grid grid-cols-2 gap-4 border-y border-slate-200 py-4 sm:grid-cols-5">
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Total 2026 Source
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-900">
                    {closeoutAudit.totalSource2026Count.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Promoted to Live 2027
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-blue-700">
                    {closeoutAudit.promotedToLiveCount.toLocaleString()}
                  </div>
                  <div className="text-[10px] text-slate-500">Deduplicated on reports</div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Un-Migrated to Sweep
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-amber-700">
                    {closeoutAudit.unmigratedPendingSweepCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Modified Pending
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-slate-800">
                    {closeoutAudit.modifiedPendingCount.toLocaleString()}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                    Already Up-to-Date
                  </div>
                  <div className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-700">
                    {closeoutAudit.alreadyUpToDateCount.toLocaleString()}
                  </div>
                </div>
              </div>

              {/* Preview of un-migrated rows to sweep */}
              {closeoutAudit.samplePendingSweep.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-medium text-slate-700">
                    Sample Un-Migrated 2026 Rows Pending Sweep (showing up to 50)
                  </div>
                  <div className="max-h-64 overflow-auto rounded-md border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                        <tr>
                          <th className="px-3 py-2">Account No</th>
                          <th className="px-3 py-2">AccntID</th>
                          <th className="px-3 py-2">Month</th>
                          <th className="px-3 py-2">Biller</th>
                          <th className="px-3 py-2">RFP No</th>
                          <th className="px-3 py-2 text-right">Amount</th>
                          <th className="px-3 py-2">Origin</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {closeoutAudit.samplePendingSweep.map((item) => (
                          <tr key={item.recordKey} className="hover:bg-slate-50/70">
                            <td className="px-3 py-2 font-mono text-slate-900">
                              {item.accountNo}
                            </td>
                            <td className="px-3 py-2 font-mono text-slate-500">
                              {item.accntId || '—'}
                            </td>
                            <td className="px-3 py-2 text-slate-700">{item.month || '—'}</td>
                            <td className="px-3 py-2 text-slate-700">{item.biller || '—'}</td>
                            <td className="px-3 py-2 font-mono text-slate-600">
                              {item.rfpNo || '—'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                              {item.amount ? formatPesoDisplay(item.amount) : '—'}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                              {item.sourceOrigin || '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Final Seal Action */}
              {isFullAdmin && !closeoutAudit.alreadyClosedOut && (
                <div className="rounded-md border border-amber-200 bg-amber-50/60 p-4">
                  <div className="text-xs font-semibold text-amber-900">
                    Confirm Final 2026 Closeout Sweep &amp; Seal
                  </div>
                  <p className="mt-1 text-xs text-amber-800">
                    Type <span className="font-mono font-bold">CLOSEOUT 2026 ARCHIVE</span> below
                    to sweep all remaining un-migrated 2026 records into{' '}
                    <span className="font-mono">Archive_2026</span> and seal the year as Closed Out.
                  </p>
                  <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-center">
                    <input
                      type="text"
                      value={closeoutPhrase}
                      onChange={(e) => setCloseoutPhrase(e.target.value)}
                      placeholder="Type CLOSEOUT 2026 ARCHIVE"
                      className="w-full max-w-xs rounded-md border border-amber-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 focus:border-amber-600 focus:outline-none focus:ring-1 focus:ring-amber-600"
                    />
                    <button
                      type="button"
                      onClick={handleExecuteCloseout2026}
                      disabled={
                        isExecutingCloseout ||
                        closeoutPhrase.trim().toUpperCase() !== 'CLOSEOUT 2026 ARCHIVE'
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-rose-700 px-4 py-2 text-xs font-medium text-white hover:bg-rose-800 disabled:bg-slate-300 disabled:text-slate-500 whitespace-nowrap shrink-0"
                    >
                      {isExecutingCloseout ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Lock className="h-3.5 w-3.5" />
                      )}
                      {isExecutingCloseout
                        ? 'Sweeping & Sealing…'
                        : 'Execute 2026 Closeout Sweep & Seal Archive_2026'}
                    </button>
                  </div>
                </div>
              )}

              {closeoutResult && (
                <div className="text-xs text-slate-600">
                  Closeout sealed <span className="font-mono">{closeoutResult.tabName}</span> with{' '}
                  <span className="font-mono font-semibold tabular-nums">
                    {closeoutResult.finalRowCount.toLocaleString()}
                  </span>{' '}
                  final rows ({closeoutResult.sweptUnmigratedCount.toLocaleString()} newly swept).
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
