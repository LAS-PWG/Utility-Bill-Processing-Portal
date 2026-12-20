import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  CheckCircle2,
  Database,
  Link2,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import {
  clearAccountMigrationStage,
  commitAccountMigration,
  inspectAccountMigration,
  stageAccountMigration,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  AccountMigrationBillerCandidate,
  AccountMigrationCommitResult,
  AccountMigrationInspectResult,
  AccountMigrationStageResult,
} from '../types/billing';
import { PortalUser } from '../types/portal';

interface AccountMigrationPanelProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  onCommitted?: () => void;
}

type ReviewBucket = 'matched' | 'rfp_only' | 'db_only' | 'billers';

export function AccountMigrationPanel({
  currentUser,
  dbConfig,
  onCommitted,
}: AccountMigrationPanelProps) {
  const [inspectResult, setInspectResult] = useState<AccountMigrationInspectResult | null>(null);
  const [billerEdits, setBillerEdits] = useState<AccountMigrationBillerCandidate[]>([]);
  // Maps RFP-Only accountNo -> target Database dbRowIndex, 'NEW', or 'EXCLUDE'
  const [rfpLinkDecisions, setRfpLinkDecisions] = useState<Record<string, string>>({});
  const [excludedMatchedRows, setExcludedMatchedRows] = useState<Set<number>>(() => new Set());
  const [excludedDbOnlyRows, setExcludedDbOnlyRows] = useState<Set<number>>(() => new Set());
  const [bucketSearch, setBucketSearch] = useState('');
  const [activeBucket, setActiveBucket] = useState<ReviewBucket>('rfp_only');

  const [stageResult, setStageResult] = useState<AccountMigrationStageResult | null>(null);
  const [commitResult, setCommitResult] = useState<AccountMigrationCommitResult | null>(null);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [overwriteExisting, setOverwriteExisting] = useState(false);

  const [isInspecting, setIsInspecting] = useState(false);
  const [isStaging, setIsStaging] = useState(false);
  const [isCommitting, setIsCommitting] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const deriveSmeType = (group?: string, utilType?: string, modifier?: string, biller?: string): string => {
    const combined = [group, modifier, utilType, biller].join(' ').toLowerCase();
    if (/street\s*light/.test(combined)) return 'SME STREETLIGHTS';
    if (/water|mwss|maynilad|manila water|primewater|hiyas|water district|waterworks/.test(combined)) {
      return 'SME COMPANY USE WATER';
    }
    return 'SME COMPANY USE ELECTRICITY';
  };

  const currentStep = commitResult
    ? 4
    : stageResult
    ? 3
    : inspectResult
    ? 2
    : 1;

  const handleRunDiscovery = async () => {
    setIsInspecting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    setStageResult(null);
    setCommitResult(null);
    try {
      const res = await inspectAccountMigration(dbConfig);
      setInspectResult(res);
      setBillerEdits(res.billerCandidates);
      const initialDecisions: Record<string, string> = {};
      for (const item of res.rfpOnlyCandidates) {
        initialDecisions[item.accountNo] = 'NEW';
      }
      setRfpLinkDecisions(initialDecisions);
      setExcludedMatchedRows(new Set());
      setExcludedDbOnlyRows(new Set());
      setBucketSearch('');
      setActiveBucket(res.rfpOnlyCandidates.length > 0 ? 'rfp_only' : 'matched');
      setInfoMsg(
        `Discovered ${res.counts.databaseTotal} Database rows and ${res.counts.rfpDistinctTotal} legitimate 2026 RFP accounts (${res.counts.billerCandidates} canonical billers${
          res.counts.filteredNonAccountCount
            ? `; excluded ${res.counts.filteredNonAccountCount} non-account fee/error rows`
            : ''
        }).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Account migration discovery failed.');
    } finally {
      setIsInspecting(false);
    }
  };

  // Canonical biller lookup by raw alias
  const billerCanonicalMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const b of billerEdits) {
      m.set(b.billerName.trim().toLowerCase(), b.billerName.trim());
      for (const al of b.aliases) {
        m.set(al.trim().toLowerCase(), b.billerName.trim());
      }
    }
    return m;
  }, [billerEdits]);

  const resolveCanonicalBiller = (raw: string): string => {
    const clean = (raw || '').trim();
    if (!clean) return '';
    return billerCanonicalMap.get(clean.toLowerCase()) || clean;
  };

  const handleRunDryRunStaging = async () => {
    if (!inspectResult) return;
    setIsStaging(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const todayIso = new Date().toISOString().slice(0, 10);
      const actor = currentUser.username || 'MIGRATION';

      const billerRows: Array<Record<string, string>> = billerEdits.map((b) => ({
        BillerID: b.billerId,
        BillerCode: b.billerCode,
        BillerName: b.billerName,
        LegalPayeeName: b.legalPayeeName,
        UtilityType: b.utilityType || 'POWER',
        DefaultPayType: b.defaultPayType || 'Cheque',
        DefaultRfpFormat: b.defaultRfpFormat || 'Electricity',
        Aliases: b.aliases.join('|'),
        PaymentNotes: '',
        Status: 'ACTIVE',
        UpdatedAt: todayIso,
        UpdatedBy: actor,
      }));

      const accountRows: Array<Record<string, string>> = [];
      const usageRows: Array<Record<string, string>> = [];
      const statusRows: Array<Record<string, string>> = [];

      let seq = 1;
      const nextAccntId = () => `ACC-${String(seq++).padStart(4, '0')}`;
      const dbRowToAccntId = new Map<number, string>();

      // 1. Matched Working Accounts
      for (const m of inspectResult.matchedWorking) {
        if (excludedMatchedRows.has(m.dbRowIndex)) continue;
        const accntId = nextAccntId();
        dbRowToAccntId.set(m.dbRowIndex, accntId);
        const canonicalBiller = resolveCanonicalBiller(m.biller);
        const effDate = m.dateActive || '2025-07-01';
        accountRows.push({
          Date: effDate,
          AccntID: accntId,
          Type: m.utilityType || 'POWER',
          Group: m.group || '',
          Area: '',
          Site: m.site || '',
          'SME Type': deriveSmeType(m.group, m.utilityType, m.modifier, canonicalBiller),
          Biller: canonicalBiller,
          Modifier: m.modifier || '',
          AccountRef: `${m.accountNo}_${m.site}_${canonicalBiller}`,
          AccountNo: m.accountNo,
          AccountNoAlt: m.accountNoAlt || '',
          Status: m.resolvedStatus || 'ACTIVE',
          User: 'MIGRATION',
        });
        if (m.usedFor || m.location) {
          usageRows.push({
            Date: effDate,
            'Account ID': accntId,
            AccountNo: m.accountNo,
            'Used For': m.usedFor || '',
            Location: m.location || '',
          });
        }
        statusRows.push({
          Date: effDate,
          AccountNo: m.accountNo,
          Status: 'ACTIVE',
          AccntID: accntId,
          Remarks: 'Migrated baseline from Database',
          User: 'MIGRATION',
        });
        if (m.dateInactive && m.dbStatus !== 'ACTIVE') {
          statusRows.push({
            Date: m.dateInactive,
            AccountNo: m.accountNo,
            Status: m.dbStatus,
            AccntID: accntId,
            Remarks: 'Historical status from Database',
            User: 'MIGRATION',
          });
        }
        if (m.hasStatusConflict && m.rfpStatus === 'ACTIVE') {
          statusRows.push({
            Date: m.latestRfpDate || '2026-01-01',
            AccountNo: m.accountNo,
            Status: 'ACTIVE',
            AccntID: accntId,
            Remarks: `Active in 2026 RFP_Request (${m.latestRfpNo || 'paid'})`,
            User: 'MIGRATION',
          });
        }
      }

      // 2. Database-Only Historical Accounts
      for (const d of inspectResult.databaseOnlyHistorical) {
        if (excludedDbOnlyRows.has(d.dbRowIndex)) continue;
        const accntId = nextAccntId();
        dbRowToAccntId.set(d.dbRowIndex, accntId);
        const canonicalBiller = resolveCanonicalBiller(d.biller);
        const effDate = d.dateActive || '2025-07-01';
        accountRows.push({
          Date: effDate,
          AccntID: accntId,
          Type: d.utilityType || 'POWER',
          Group: d.group || '',
          Area: '',
          Site: d.site || '',
          'SME Type': deriveSmeType(d.group, d.utilityType, d.modifier, canonicalBiller),
          Biller: canonicalBiller,
          Modifier: d.modifier || '',
          AccountRef: `${d.accountNo}_${d.site}_${canonicalBiller}`,
          AccountNo: d.accountNo,
          AccountNoAlt: d.accountNoAlt || '',
          Status: d.status || 'INACTIVE',
          User: 'MIGRATION',
        });
        if (d.usedFor || d.location) {
          usageRows.push({
            Date: effDate,
            'Account ID': accntId,
            AccountNo: d.accountNo,
            'Used For': d.usedFor || '',
            Location: d.location || '',
          });
        }
        statusRows.push({
          Date: effDate,
          AccountNo: d.accountNo,
          Status: 'ACTIVE',
          AccntID: accntId,
          Remarks: 'Migrated baseline from Database',
          User: 'MIGRATION',
        });
        if (d.status !== 'ACTIVE') {
          statusRows.push({
            Date: d.dateInactive || '2025-07-01',
            AccountNo: d.accountNo,
            Status: d.status,
            AccntID: accntId,
            Remarks: 'Status as of 07/2025 in Database',
            User: 'MIGRATION',
          });
        }
      }

      // 3. RFP-Only Working Accounts (either linked to existing Database AccntID, minted as new, or excluded)
      for (const r of inspectResult.rfpOnlyCandidates) {
        const decision = rfpLinkDecisions[r.accountNo] || 'NEW';
        if (decision === 'EXCLUDE') continue;
        const linkedDbRow = decision !== 'NEW' ? Number(decision) : NaN;
        const accntId =
          Number.isFinite(linkedDbRow) && dbRowToAccntId.has(linkedDbRow)
            ? dbRowToAccntId.get(linkedDbRow)!
            : nextAccntId();
        const isLinkedRename = Number.isFinite(linkedDbRow) && dbRowToAccntId.has(linkedDbRow);
        const canonicalBiller = resolveCanonicalBiller(r.biller);
        const effDate = r.latestRfpDate || '2026-01-01';

        accountRows.push({
          Date: effDate,
          AccntID: accntId,
          Type: r.utilityType || 'POWER',
          Group: r.group || '',
          Area: '',
          Site: r.site || '',
          'SME Type': deriveSmeType(r.group, r.utilityType, '', canonicalBiller),
          Biller: canonicalBiller,
          Modifier: '',
          AccountRef: `${r.accountNo}_${r.site}_${canonicalBiller}`,
          AccountNo: r.accountNo,
          AccountNoAlt: '',
          Status: r.status || 'ACTIVE',
          User: 'MIGRATION',
        });
        statusRows.push({
          Date: effDate,
          AccountNo: r.accountNo,
          Status: r.status || 'ACTIVE',
          AccntID: accntId,
          Remarks: isLinkedRename
            ? `Linked renamed account from 2026 RFP_Request (${r.latestRfpNo || 'active'})`
            : `Working account from 2026 RFP_Request (${r.latestRfpNo || 'active'})`,
          User: 'MIGRATION',
        });
      }

      const staged = await stageAccountMigration(dbConfig, {
        billerRows,
        accountRows,
        usageRows,
        statusRows,
        actorUsername: currentUser.username,
        actorRole: currentUser.accessLevel,
      });
      setStageResult(staged);
      setInfoMsg(
        `Staged into isolated _Stage_LUT_* tabs: ${staged.counts.billers} billers, ${staged.counts.accounts} account snapshots, ${staged.counts.usage} usage rows, ${staged.counts.status} status rows. Review them in Google Sheets before committing.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Dry-run staging failed.');
    } finally {
      setIsStaging(false);
    }
  };

  const handleCommitMigration = async () => {
    setIsCommitting(true);
    setErrorMsg(null);
    setInfoMsg(null);
    try {
      const res = await commitAccountMigration(dbConfig, {
        confirmPhrase,
        overwriteExisting,
        clearStageAfter: true,
        actorUsername: currentUser.username,
        actorRole: currentUser.accessLevel,
      });
      setCommitResult(res);
      setConfirmPhrase('');
      setInfoMsg(
        `Committed live: LUT_Billers (${res.counts.billers}), LUT_Accnts (${res.counts.accounts}), LUT_AccntUsage (${res.counts.usage}), LUT_AccntStatus (${res.counts.status}).`
      );
      onCommitted?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Commit failed.');
    } finally {
      setIsCommitting(false);
    }
  };

  const handleClearStage = async () => {
    setIsClearing(true);
    setErrorMsg(null);
    try {
      const res = await clearAccountMigrationStage(
        dbConfig,
        currentUser.username,
        currentUser.accessLevel
      );
      setStageResult(null);
      setInfoMsg(
        res.removedTabs.length > 0
          ? `Removed staging tabs: ${res.removedTabs.join(', ')}.`
          : 'No staging tabs present.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to clear staging tabs.');
    } finally {
      setIsClearing(false);
    }
  };

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <div className="flex items-center gap-2">
            <Database className="h-4 w-4 text-blue-700" />
            <h3 className="text-sm font-bold text-slate-900">
              Account &amp; Biller Migration Wizard (`LUT_Billers`, `LUT_Accnts`, `LUT_AccntUsage`, `LUT_AccntStatus`)
            </h3>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Reconciles <code className="font-mono">POWER WATER BILLS</code> (<code className="font-mono">Database</code> + 2026 <code className="font-mono">RFP_Request</code>) read-only into effective-dated master tables using continuous <code className="font-mono">ACC-0001</code> IDs and <code className="font-mono">POWER</code>/<code className="font-mono">WATER</code> types.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleRunDiscovery()}
          disabled={isInspecting}
          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
        >
          {isInspecting ? (
            <RefreshCw className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <Play className="h-3.5 w-3.5" />
          )}
          {inspectResult ? 'Re-Scan Sources (Read-Only)' : 'Stage 1: Run Read-Only Discovery'}
        </button>
      </div>

      {/* 4-Step Progress Stepper */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 text-xs">
        {[
          { step: 1, label: '1. Read-Only Discovery' },
          { step: 2, label: '2. Review & Link Accounts' },
          { step: 3, label: '3. Dry-Run Staging' },
          { step: 4, label: '4. Atomic Commit' },
        ].map((s) => {
          const isDone = currentStep > s.step || (s.step === 4 && Boolean(commitResult));
          const isActive = currentStep === s.step && !commitResult;
          return (
            <div
              key={s.step}
              className={`rounded-lg border px-3 py-2 font-medium flex items-center gap-1.5 ${
                isDone
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : isActive
                  ? 'border-blue-300 bg-blue-50 text-blue-800'
                  : 'border-slate-200 bg-slate-50 text-slate-500'
              }`}
            >
              {isDone && <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />}
              <span className="truncate">{s.label}</span>
            </div>
          );
        })}
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 flex items-start gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      )}

      {infoMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 flex items-start gap-2">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{infoMsg}</span>
        </div>
      )}

      {/* Stage 2: Bucket Summary Cards & Interactive Reconciliation */}
      {inspectResult && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
            <button
              type="button"
              onClick={() => setActiveBucket('matched')}
              className={`rounded-lg border p-3 text-left transition-colors ${
                activeBucket === 'matched'
                  ? 'border-emerald-500 bg-emerald-50/70'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">Matched Working</div>
              <div className="mt-0.5 text-lg font-bold text-slate-900 tabular-nums">
                {inspectResult.counts.matchedWorking - excludedMatchedRows.size}
                {excludedMatchedRows.size > 0 && (
                  <span className="ml-1.5 text-xs font-medium text-slate-400">
                    / {inspectResult.counts.matchedWorking}
                  </span>
                )}
              </div>
              <div className="text-[10.5px] text-slate-500">
                {excludedMatchedRows.size > 0
                  ? `${excludedMatchedRows.size} excluded · In Database + RFP`
                  : 'In Database + 2026 RFP_Request'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveBucket('rfp_only')}
              className={`rounded-lg border p-3 text-left transition-colors ${
                activeBucket === 'rfp_only'
                  ? 'border-amber-500 bg-amber-50/70'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">RFP-Only / Possible Renamed</div>
              <div className="mt-0.5 text-lg font-bold text-amber-700 tabular-nums">
                {inspectResult.rfpOnlyCandidates.filter((i) => rfpLinkDecisions[i.accountNo] !== 'EXCLUDE').length}
                {inspectResult.rfpOnlyCandidates.some((i) => rfpLinkDecisions[i.accountNo] === 'EXCLUDE') && (
                  <span className="ml-1.5 text-xs font-medium text-slate-400">
                    / {inspectResult.counts.rfpOnlyCandidates}
                  </span>
                )}
              </div>
              <div className="text-[10.5px] text-slate-500">Link, mint new, or exclude</div>
            </button>

            <button
              type="button"
              onClick={() => setActiveBucket('db_only')}
              className={`rounded-lg border p-3 text-left transition-colors ${
                activeBucket === 'db_only'
                  ? 'border-blue-500 bg-blue-50/70'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">Database-Only Historical</div>
              <div className="mt-0.5 text-lg font-bold text-slate-900 tabular-nums">
                {inspectResult.counts.databaseOnlyHistorical - excludedDbOnlyRows.size}
                {excludedDbOnlyRows.size > 0 && (
                  <span className="ml-1.5 text-xs font-medium text-slate-400">
                    / {inspectResult.counts.databaseOnlyHistorical}
                  </span>
                )}
              </div>
              <div className="text-[10.5px] text-slate-500">
                {excludedDbOnlyRows.size > 0
                  ? `${excludedDbOnlyRows.size} excluded · Historical`
                  : 'Inactive / Terminated / Unbilled 2026'}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setActiveBucket('billers')}
              className={`rounded-lg border p-3 text-left transition-colors ${
                activeBucket === 'billers'
                  ? 'border-blue-500 bg-blue-50/70'
                  : 'border-slate-200 bg-white hover:bg-slate-50'
              }`}
            >
              <div className="text-[11px] font-medium text-slate-500">Biller Normalization</div>
              <div className="mt-0.5 text-lg font-bold text-slate-900 tabular-nums">
                {billerEdits.length}
              </div>
              <div className="text-[10.5px] text-slate-500">Canonical billers for LUT_Billers</div>
            </button>
          </div>

          {/* Bucket Search & Bulk Include / Exclude Toolbar */}
          {activeBucket !== 'billers' && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={bucketSearch}
                  onChange={(e) => setBucketSearch(e.target.value)}
                  placeholder="Filter accounts in this bucket by Account No., Site, Biller, Status..."
                  className="w-full rounded-md border border-slate-200 bg-white py-1 pl-8 pr-7 text-xs"
                />
                {bucketSearch && (
                  <button
                    type="button"
                    onClick={() => setBucketSearch('')}
                    aria-label="Clear filter"
                    title="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {activeBucket === 'rfp_only' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const next: Record<string, string> = {};
                        for (const i of inspectResult.rfpOnlyCandidates) next[i.accountNo] = 'NEW';
                        setRfpLinkDecisions(next);
                      }}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Include All
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setRfpLinkDecisions((prev) => {
                          const next = { ...prev };
                          for (const i of inspectResult.rfpOnlyCandidates) {
                            if (!i.verifiedInMigratedSoa) next[i.accountNo] = 'EXCLUDE';
                          }
                          return next;
                        });
                      }}
                      className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                    >
                      Exclude Unverified
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next: Record<string, string> = {};
                        for (const i of inspectResult.rfpOnlyCandidates) next[i.accountNo] = 'EXCLUDE';
                        setRfpLinkDecisions(next);
                      }}
                      className="rounded border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100"
                    >
                      Exclude All
                    </button>
                  </>
                )}
                {activeBucket === 'matched' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setExcludedMatchedRows(new Set())}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Include All
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setExcludedMatchedRows(new Set(inspectResult.matchedWorking.map((m) => m.dbRowIndex)))
                      }
                      className="rounded border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100"
                    >
                      Exclude All
                    </button>
                  </>
                )}
                {activeBucket === 'db_only' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setExcludedDbOnlyRows(new Set())}
                      className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                    >
                      Include All
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setExcludedDbOnlyRows(
                          new Set(
                            inspectResult.databaseOnlyHistorical
                              .filter((d) => d.status === 'TERMINATED')
                              .map((d) => d.dbRowIndex)
                          )
                        )
                      }
                      className="rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                    >
                      Exclude Terminated
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setExcludedDbOnlyRows(
                          new Set(inspectResult.databaseOnlyHistorical.map((d) => d.dbRowIndex))
                        )
                      }
                      className="rounded border border-red-200 bg-red-50 px-2 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100"
                    >
                      Exclude All
                    </button>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Bucket Table */}
          <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
            {activeBucket === 'rfp_only' && (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="w-10 px-2.5 py-2 text-center">Incl.</th>
                    <th className="px-3 py-2">2026 RFP Account No.</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Site / Dev</th>
                    <th className="px-3 py-2">Biller</th>
                    <th className="px-3 py-2">Latest 2026 RFP</th>
                    <th className="px-3 py-2">Action / Link Decision</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inspectResult.rfpOnlyCandidates.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                        All 2026 RFP_Request working accounts matched Database cleanly!
                      </td>
                    </tr>
                  ) : (
                    inspectResult.rfpOnlyCandidates
                      .filter((item) => {
                        const q = bucketSearch.trim().toLowerCase();
                        if (!q) return true;
                        return [item.accountNo, item.site, item.developer, item.biller, item.latestRfpNo]
                          .join(' ')
                          .toLowerCase()
                          .includes(q);
                      })
                      .map((item, idx) => {
                        const decision = rfpLinkDecisions[item.accountNo] || 'NEW';
                        const isExcluded = decision === 'EXCLUDE';
                        return (
                          <tr
                            key={`${item.accountNo}-${idx}`}
                            className={`transition-colors ${
                              isExcluded ? 'bg-slate-50/80 opacity-55' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="px-2.5 py-2 text-center">
                              <input
                                type="checkbox"
                                checked={!isExcluded}
                                onChange={(e) =>
                                  setRfpLinkDecisions((prev) => ({
                                    ...prev,
                                    [item.accountNo]: e.target.checked ? 'NEW' : 'EXCLUDE',
                                  }))
                                }
                                title={isExcluded ? 'Include account in migration' : 'Exclude account from migration'}
                                className="h-3.5 w-3.5 rounded border-slate-300"
                              />
                            </td>
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900">
                              <div className={isExcluded ? 'line-through' : ''}>{item.accountNo}</div>
                              {isExcluded ? (
                                <span className="mt-0.5 inline-flex rounded bg-red-50 px-1.5 py-0.5 font-sans text-[9.5px] font-medium text-red-700">
                                  Excluded
                                </span>
                              ) : (
                                item.verifiedInMigratedSoa && (
                                  <span className="mt-0.5 inline-flex rounded bg-emerald-50 px-1.5 py-0.5 font-sans text-[9.5px] font-medium text-emerald-700">
                                    Verified SOA_BILL
                                  </span>
                                )
                              )}
                            </td>
                            <td className="px-3 py-2">{item.utilityType}</td>
                            <td className="px-3 py-2">
                              {item.site} {item.developer ? `· ${item.developer}` : ''}
                            </td>
                            <td className="px-3 py-2">{item.biller || '—'}</td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-600">
                              {item.latestRfpNo || '—'} ({item.rfpCount}x)
                            </td>
                            <td className="px-3 py-2">
                              <select
                                value={decision}
                                onChange={(e) =>
                                  setRfpLinkDecisions((prev) => ({
                                    ...prev,
                                    [item.accountNo]: e.target.value,
                                  }))
                                }
                                className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-[11px]"
                              >
                                <option value="NEW">Mint New AccntID</option>
                                <option value="EXCLUDE">Exclude (Do Not Migrate)</option>
                                {item.suggestedMatches.map((sug) => (
                                  <option key={sug.dbRowIndex} value={String(sug.dbRowIndex)}>
                                    Link to {sug.accountNo} ({sug.status} · {sug.usedFor.slice(0, 24) || 'Same Site/Biller'})
                                  </option>
                                ))}
                              </select>
                            </td>
                          </tr>
                        );
                      })
                  )}
                </tbody>
              </table>
            )}

            {activeBucket === 'matched' && (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="w-10 px-2.5 py-2 text-center">Incl.</th>
                    <th className="px-3 py-2">Account No. / CAN</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Site / Dev</th>
                    <th className="px-3 py-2">Biller</th>
                    <th className="px-3 py-2">Used For / Location</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inspectResult.matchedWorking
                    .filter((m) => {
                      const q = bucketSearch.trim().toLowerCase();
                      if (!q) return true;
                      return [m.accountNo, m.accountNoAlt, m.site, m.developer, m.biller, m.usedFor, m.location, m.resolvedStatus]
                        .join(' ')
                        .toLowerCase()
                        .includes(q);
                    })
                    .map((m) => {
                      const isExcluded = excludedMatchedRows.has(m.dbRowIndex);
                      return (
                        <tr
                          key={`${m.dbRowIndex}-${m.accountNo}`}
                          className={isExcluded ? 'bg-slate-50/80 opacity-55' : 'hover:bg-slate-50'}
                        >
                          <td className="px-2.5 py-1.5 text-center">
                            <input
                              type="checkbox"
                              checked={!isExcluded}
                              onChange={(e) =>
                                setExcludedMatchedRows((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.delete(m.dbRowIndex);
                                  else next.add(m.dbRowIndex);
                                  return next;
                                })
                              }
                              className="h-3.5 w-3.5 rounded border-slate-300"
                            />
                          </td>
                          <td className="px-3 py-1.5 font-mono">
                            <div className={`font-semibold text-slate-900 ${isExcluded ? 'line-through' : ''}`}>
                              {m.accountNo}
                            </div>
                            {m.accountNoAlt && (
                              <div className="text-[10px] text-slate-500">CAN: {m.accountNoAlt}</div>
                            )}
                          </td>
                          <td className="px-3 py-1.5">{m.utilityType}</td>
                          <td className="px-3 py-1.5">
                            {m.site} · {m.developer}
                          </td>
                          <td className="px-3 py-1.5">{resolveCanonicalBiller(m.biller)}</td>
                          <td className="px-3 py-1.5 max-w-[220px]">
                            <div className="truncate">{m.usedFor || '—'}</div>
                            {m.location && (
                              <div className="text-[10px] text-slate-500 truncate">Loc: {m.location}</div>
                            )}
                          </td>
                          <td className="px-3 py-1.5">
                            {isExcluded ? (
                              <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
                                Excluded
                              </span>
                            ) : (
                              <>
                                <span className="font-semibold text-emerald-700">{m.resolvedStatus}</span>
                                {m.hasStatusConflict && (
                                  <span className="ml-1 rounded bg-amber-100 px-1 py-0.5 text-[9.5px] text-amber-800">
                                    was {m.dbStatus}
                                  </span>
                                )}
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            )}

            {activeBucket === 'db_only' && (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="w-10 px-2.5 py-2 text-center">Incl.</th>
                    <th className="px-3 py-2">Account No. / CAN</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Site / Dev</th>
                    <th className="px-3 py-2">Biller</th>
                    <th className="px-3 py-2">Location</th>
                    <th className="px-3 py-2">Status (07/2025)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inspectResult.databaseOnlyHistorical
                    .filter((d) => {
                      const q = bucketSearch.trim().toLowerCase();
                      if (!q) return true;
                      return [d.accountNo, d.accountNoAlt, d.site, d.developer, d.biller, d.location, d.status]
                        .join(' ')
                        .toLowerCase()
                        .includes(q);
                    })
                    .map((d) => {
                      const isExcluded = excludedDbOnlyRows.has(d.dbRowIndex);
                      return (
                        <tr
                          key={`${d.dbRowIndex}-${d.accountNo}`}
                          className={isExcluded ? 'bg-slate-50/80 opacity-55' : 'hover:bg-slate-50'}
                        >
                          <td className="px-2.5 py-1.5 text-center">
                            <input
                              type="checkbox"
                              checked={!isExcluded}
                              onChange={(e) =>
                                setExcludedDbOnlyRows((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.delete(d.dbRowIndex);
                                  else next.add(d.dbRowIndex);
                                  return next;
                                })
                              }
                              className="h-3.5 w-3.5 rounded border-slate-300"
                            />
                          </td>
                          <td className={`px-3 py-1.5 font-mono font-semibold text-slate-900 ${isExcluded ? 'line-through' : ''}`}>
                            {d.accountNo}
                          </td>
                          <td className="px-3 py-1.5">{d.utilityType}</td>
                          <td className="px-3 py-1.5">
                            {d.site} · {d.developer}
                          </td>
                          <td className="px-3 py-1.5">{resolveCanonicalBiller(d.biller)}</td>
                          <td className="px-3 py-1.5 text-slate-600">{d.location || '—'}</td>
                          <td className="px-3 py-1.5">
                            {isExcluded ? (
                              <span className="rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-medium text-red-700">
                                Excluded
                              </span>
                            ) : (
                              d.status
                            )}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            )}

            {activeBucket === 'billers' && (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">Code</th>
                    <th className="px-3 py-2">Canonical Biller Name</th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Default Pay</th>
                    <th className="px-3 py-2 text-right">Accts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {billerEdits.map((b, idx) => (
                    <tr key={b.billerId}>
                      <td className="px-3 py-1.5">
                        <input
                          type="text"
                          value={b.billerCode}
                          onChange={(e) =>
                            setBillerEdits((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, billerCode: e.target.value.toUpperCase() } : row
                              )
                            )
                          }
                          className="w-24 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[11px]"
                        />
                      </td>
                      <td className="px-3 py-1.5">
                        <input
                          type="text"
                          value={b.billerName}
                          onChange={(e) =>
                            setBillerEdits((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, billerName: e.target.value } : row
                              )
                            )
                          }
                          className="w-full rounded border border-slate-200 bg-white px-1.5 py-0.5 text-xs"
                        />
                      </td>
                      <td className="px-3 py-1.5">
                        <select
                          value={b.utilityType}
                          onChange={(e) =>
                            setBillerEdits((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, utilityType: e.target.value } : row
                              )
                            )
                          }
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px]"
                        >
                          <option value="POWER">POWER</option>
                          <option value="WATER">WATER</option>
                        </select>
                      </td>
                      <td className="px-3 py-1.5">
                        <select
                          value={b.defaultPayType}
                          onChange={(e) =>
                            setBillerEdits((prev) =>
                              prev.map((row, i) =>
                                i === idx ? { ...row, defaultPayType: e.target.value } : row
                              )
                            )
                          }
                          className="rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[11px]"
                        >
                          <option value="Online">Online</option>
                          <option value="Cheque">Cheque</option>
                          <option value="Cheque-URGENT">Cheque-URGENT</option>
                          <option value="Online - GCash to Site">Online - GCash to Site</option>
                        </select>
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono tabular-nums">{b.accountCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          {/* Stage 3 Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-600">
              <Link2 className="h-3.5 w-3.5 text-blue-600" />
              <span>
                Source <code className="font-mono">POWER WATER BILLS</code> is read-only. Stage 3 writes only to isolated <code className="font-mono">_Stage_LUT_*</code> tabs.
              </span>
            </div>
            <div className="flex items-center gap-2">
              {stageResult && (
                <button
                  type="button"
                  onClick={() => void handleClearStage()}
                  disabled={isClearing}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Clear Stage Tabs
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleRunDryRunStaging()}
                disabled={isStaging}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {isStaging ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Building2 className="h-3.5 w-3.5" />}
                Stage 3: Run Dry-Run Staging (`_Stage_LUT_*`)
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Stage 4: Atomic Commit */}
      {stageResult && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
          <div className="flex items-center gap-2 text-xs font-bold text-emerald-900">
            <ShieldCheck className="h-4 w-4 text-emerald-700" />
            Stage 4: Atomic Commit to Live `LUT_Billers`, `LUT_Accnts`, `LUT_AccntUsage` &amp; `LUT_AccntStatus`
          </div>
          <p className="text-xs text-slate-700">
            Ready to commit <strong>{stageResult.counts.billers}</strong> billers,{' '}
            <strong>{stageResult.counts.accounts}</strong> account snapshots,{' '}
            <strong>{stageResult.counts.usage}</strong> usage entries, and{' '}
            <strong>{stageResult.counts.status}</strong> status entries. Auto-creates <code className="font-mono">LUT_Billers</code> and appends trailing <code className="font-mono">AccntID | Remarks | User</code> columns on <code className="font-mono">LUT_AccntStatus</code>.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={overwriteExisting}
                onChange={(e) => setOverwriteExisting(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300"
              />
              Overwrite existing rows in target LUT tabs
            </label>
            <input
              type="text"
              value={confirmPhrase}
              onChange={(e) => setConfirmPhrase(e.target.value)}
              placeholder='Type "COMMIT ACCOUNTS" to enable'
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs"
            />
            <button
              type="button"
              disabled={isCommitting || confirmPhrase.trim().toUpperCase() !== 'COMMIT ACCOUNTS'}
              onClick={() => void handleCommitMigration()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-800 disabled:opacity-50"
            >
              {isCommitting ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
              Commit Live to Utility Bill V2027
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
