import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Filter,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  fetchArchiveManifest,
  fetchArchiveYearsOnDemand,
} from '../services/archiveService';
import {
  formatPesoDisplay,
  matchesAccountAwareTokens,
  normalizeAccountKey,
  normalizeAccountSearchDigits,
  parseMoneyNumber,
  sanitizeExternalUrl,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  ArchiveManifestEntry,
  ArchiveManifestResponse,
  ArchivedBillRecord,
  HISTORICAL_ARCHIVE_SPREADSHEET_ID,
} from '../types/archive';
import { BillingWorkspaceSnapshot, SOA_MONTH_OPTIONS } from '../types/billing';
import { exportRowsToCsv, formatDisplayDate } from '../utils/billingUi';

interface HistoricalArchiveViewProps {
  dbConfig: DatabaseConfig;
  snapshot: BillingWorkspaceSnapshot | null;
  onOpenAccountLedger?: (accountNo: string) => void;
}

const PAGE_SIZE = 100;
const ARCHIVE_SHEET_URL = `https://docs.google.com/spreadsheets/d/${HISTORICAL_ARCHIVE_SPREADSHEET_ID}/edit`;

function formatPeso(value: number): string {
  const num = Number.isFinite(value) ? value : 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}₱${Math.abs(num).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function parseNumericVal(raw: string | undefined): number {
  if (!raw || raw === '—') return 0;
  const cleaned = raw.replace(/,/g, '').replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export function HistoricalArchiveView({
  dbConfig,
  snapshot,
  onOpenAccountLedger,
}: HistoricalArchiveViewProps) {
  const [manifest, setManifest] = useState<ArchiveManifestResponse | null>(null);
  const [isLoadingManifest, setIsLoadingManifest] = useState(true);
  const [selectedYears, setSelectedYears] = useState<string[]>([]);
  const [recordsByYear, setRecordsByYear] = useState<Record<string, ArchivedBillRecord[]>>({});
  const [isLoadingYears, setIsLoadingYears] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [developerFilter, setDeveloperFilter] = useState('ALL');
  const [billerFilter, setBillerFilter] = useState('ALL');
  const [siteFilter, setSiteFilter] = useState('ALL');
  const [monthFilter, setMonthFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [hidePromotedToLive, setHidePromotedToLive] = useState(true);
  const [hideCancelled, setHideCancelled] = useState(true);
  const [page, setPage] = useState(1);

  const loadYears = useCallback(
    async (yearsToLoad: string[], bypassCache = false) => {
      if (yearsToLoad.length === 0) return;
      setIsLoadingYears(true);
      setErrorMessage(null);
      try {
        const res = await fetchArchiveYearsOnDemand(dbConfig, yearsToLoad, { bypassCache });
        if (res.manifest) setManifest(res.manifest);
        setRecordsByYear((prev) => ({ ...prev, ...res.byYear }));
      } catch (err) {
        setErrorMessage(
          err instanceof Error ? err.message : 'Failed to load archived year data.'
        );
      } finally {
        setIsLoadingYears(false);
      }
    },
    [dbConfig]
  );

  const loadManifestInitial = useCallback(
    async (bypassCache = false) => {
      setIsLoadingManifest(true);
      setErrorMessage(null);
      try {
        const data = await fetchArchiveManifest(dbConfig, { bypassCache });
        setManifest(data);
        const existingEntries = (data.entries || [])
          .filter((e) => e.tabExists && e.rowCount > 0)
          .sort((a, b) => Number(b.year) - Number(a.year));
        if (existingEntries.length > 0) {
          const initialYear = existingEntries[0].year;
          setSelectedYears((prev) => {
            const next = prev.length > 0 ? prev : [initialYear];
            void loadYears(next, bypassCache);
            return next;
          });
        }
      } catch (err) {
        setErrorMessage(
          err instanceof Error
            ? err.message
            : 'Unable to read Historical Archive manifest. Ensure Code.gs v2.11.0 is deployed and has access to 1JFx...4mc.'
        );
      } finally {
        setIsLoadingManifest(false);
      }
    },
    [dbConfig, loadYears]
  );

  useEffect(() => {
    void loadManifestInitial(false);
  }, [loadManifestInitial]);

  const handleToggleYear = (year: string) => {
    setPage(1);
    setSelectedYears((prev) => {
      if (prev.includes(year)) {
        return prev.filter((y) => y !== year);
      }
      const next = [...prev, year].sort((a, b) => Number(b) - Number(a));
      if (!recordsByYear[year]) {
        void loadYears([year], false);
      }
      return next;
    });
  };

  const handleSelectAllArchivedYears = () => {
    const allAvail = (manifest?.entries || [])
      .filter((e) => e.tabExists && e.rowCount > 0)
      .map((e) => e.year)
      .sort((a, b) => Number(b) - Number(a));
    if (allAvail.length === 0) return;
    setPage(1);
    setSelectedYears(allAvail);
    const missing = allAvail.filter((y) => !recordsByYear[y]);
    if (missing.length > 0) {
      void loadYears(missing, false);
    }
  };

  // Build account equivalence lookup so searching by new/old account no or AccntID finds full multi-year history
  const accountAliasMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const acct of snapshot?.masterAccounts || []) {
      const tokens = [
        acct.accntId,
        acct.currentAccountNo,
        acct.currentAccountNoAlt,
        ...(acct.linkedAccountNos || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      const keys = [
        acct.currentAccountNo,
        acct.currentAccountNoAlt,
        ...(acct.linkedAccountNos || []),
      ];
      for (const raw of keys) {
        const k = normalizeAccountKey(raw || '');
        if (k) map.set(k, tokens);
      }
    }
    return map;
  }, [snapshot?.masterAccounts]);

  const loadedRecords = useMemo<ArchivedBillRecord[]>(() => {
    const list: ArchivedBillRecord[] = [];
    for (const yr of selectedYears) {
      const rows = recordsByYear[yr] || [];
      list.push(...rows);
    }
    return list;
  }, [selectedYears, recordsByYear]);

  const filterOptions = useMemo(() => {
    const devs = new Set<string>();
    const billers = new Set<string>();
    const sites = new Set<string>();
    const statuses = new Set<string>();
    for (const r of loadedRecords) {
      if (r.developer) devs.add(r.developer);
      if (r.biller) billers.add(r.biller);
      if (r.site) sites.add(r.site);
      if (r.migrationStatus) statuses.add(r.migrationStatus);
    }
    return {
      developers: Array.from(devs).sort((a, b) => a.localeCompare(b)),
      billers: Array.from(billers).sort((a, b) => a.localeCompare(b)),
      sites: Array.from(sites).sort((a, b) => a.localeCompare(b)),
      statuses: Array.from(statuses).sort((a, b) => a.localeCompare(b)),
    };
  }, [loadedRecords]);

  const filteredRecords = useMemo<ArchivedBillRecord[]>(() => {
    const tokens = searchQuery
      .trim()
      .toLowerCase()
      .split(/[\s,]+/)
      .filter(Boolean);

    return loadedRecords.filter((r) => {
      if (hidePromotedToLive && r.isPromotedToLive) return false;
      if (hideCancelled && r.isCancelled) return false;
      if (developerFilter !== 'ALL' && r.developer !== developerFilter) return false;
      if (billerFilter !== 'ALL' && r.biller !== billerFilter) return false;
      if (siteFilter !== 'ALL' && r.site !== siteFilter) return false;
      if (monthFilter !== 'ALL' && r.month !== monthFilter) return false;
      if (statusFilter !== 'ALL' && r.migrationStatus !== statusFilter) return false;

      if (tokens.length === 0) return true;
      const acctAliases = accountAliasMap.get(normalizeAccountKey(r.accountNo)) || '';
      const hay = [
        r.accountNo,
        r.accntId,
        acctAliases,
        r.year,
        r.month,
        r.biller,
        r.site,
        r.developer,
        r.rfpNo,
        r.cvNo,
        r.orSummary,
        r.status,
        r.migrationStatus,
        r.sourceOrigin,
      ].join(' ');
      if (
        matchesAccountAwareTokens(
          hay,
          r.accountNo,
          tokens.join(' '),
          snapshot
        )
      ) {
        return true;
      }
      const hayLow = hay.toLowerCase();
      return tokens.every((tok) => {
        if (hayLow.includes(tok)) return true;
        const compact = normalizeAccountSearchDigits(tok);
        return compact.length >= 3 && hayLow.includes(compact);
      });
    });
  }, [
    loadedRecords,
    snapshot,
    hidePromotedToLive,
    hideCancelled,
    developerFilter,
    billerFilter,
    siteFilter,
    monthFilter,
    statusFilter,
    searchQuery,
    accountAliasMap,
  ]);

  useEffect(() => {
    setPage(1);
  }, [
    searchQuery,
    developerFilter,
    billerFilter,
    siteFilter,
    monthFilter,
    statusFilter,
    hidePromotedToLive,
    hideCancelled,
  ]);

  const summary = useMemo(() => {
    let totalAmount = 0;
    let totalRfpAmount = 0;
    let totalConsumption = 0;
    let cvMatchedCount = 0;
    const uniqueAccounts = new Set<string>();

    for (const r of filteredRecords) {
      if (!r.isCancelled) {
        totalAmount += parseMoneyNumber(r.amount) ?? 0;
        totalRfpAmount += parseMoneyNumber(r.rfpAmount || r.amount) ?? 0;
        totalConsumption += parseNumericVal(r.consumption);
      }
      if (r.cvNo) cvMatchedCount += 1;
      const k = normalizeAccountKey(r.accountNo);
      if (k) uniqueAccounts.add(r.accntId || k);
    }

    return {
      count: filteredRecords.length,
      uniqueAccounts: uniqueAccounts.size,
      totalAmount,
      totalRfpAmount,
      totalConsumption,
      cvMatchedCount,
    };
  }, [filteredRecords]);

  const totalPages = Math.max(1, Math.ceil(filteredRecords.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRecords = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredRecords.slice(start, start + PAGE_SIZE);
  }, [filteredRecords, safePage]);

  const handleExportDetailCsv = () => {
    if (filteredRecords.length === 0) return;
    const headers = [
      'Archive Tab',
      'Year',
      'Month',
      'AccntID',
      'Account No',
      'Developer',
      'Biller',
      'Site',
      'Transaction Type',
      'Date From',
      'Date To',
      'Due Date',
      'Consumption',
      'Amount',
      'Pay Type',
      'RFP No',
      'RFP Date',
      'RFP Amount',
      'RFP Status',
      'CV Number',
      'CV Date',
      'Date Received',
      'Payment Date',
      'OR Summary',
      'Migration Status',
      'Source Origin',
      'Record Key',
    ];
    const rows = filteredRecords.map((r) => [
      r.archiveTabName,
      r.year,
      r.month,
      r.accntId,
      r.accountNo,
      r.developer,
      r.biller,
      r.site,
      r.type,
      r.dateFrom || '',
      r.dateTo || '',
      r.dueDate || '',
      r.consumption || '',
      r.amount || '',
      r.payType || '',
      r.rfpNo || '',
      r.rfpDate || '',
      r.rfpAmount || '',
      r.status || '',
      r.cvNo || '',
      r.cvDate || '',
      r.cvReceivedDate || '',
      r.paymentDate || '',
      r.orSummary || '',
      r.migrationStatus || '',
      r.sourceOrigin || '',
      r.recordKey || '',
    ]);
    const yearTag = selectedYears.length > 0 ? selectedYears.join('_') : 'all';
    exportRowsToCsv(`Historical_Archive_Detail_${yearTag}.csv`, headers, rows);
  };

  const handleExportMonthlySummaryCsv = () => {
    if (filteredRecords.length === 0) return;
    interface Rollup {
      year: string;
      month: string;
      developer: string;
      biller: string;
      count: number;
      consumption: number;
      billAmount: number;
      rfpAmount: number;
      cvMatched: number;
    }
    const map = new Map<string, Rollup>();
    for (const r of filteredRecords) {
      const key = `${r.year}|${r.month}|${r.developer}|${r.biller}`;
      let agg = map.get(key);
      if (!agg) {
        agg = {
          year: r.year,
          month: r.month || '(Unspecified)',
          developer: r.developer || '(Unspecified)',
          biller: r.biller || '(Unspecified)',
          count: 0,
          consumption: 0,
          billAmount: 0,
          rfpAmount: 0,
          cvMatched: 0,
        };
        map.set(key, agg);
      }
      agg.count += 1;
      if (!r.isCancelled) {
        agg.consumption += parseNumericVal(r.consumption);
        agg.billAmount += parseMoneyNumber(r.amount) ?? 0;
        agg.rfpAmount += parseMoneyNumber(r.rfpAmount || r.amount) ?? 0;
      }
      if (r.cvNo) agg.cvMatched += 1;
    }

    const monthRank = (mo: string) => {
      const idx = SOA_MONTH_OPTIONS.findIndex((m) => m.toLowerCase() === mo.toLowerCase());
      return idx >= 0 ? idx : 99;
    };

    const sorted = Array.from(map.values()).sort((a, b) => {
      if (a.year !== b.year) return Number(a.year) - Number(b.year);
      const mr = monthRank(a.month) - monthRank(b.month);
      if (mr !== 0) return mr;
      const dr = a.developer.localeCompare(b.developer);
      if (dr !== 0) return dr;
      return a.biller.localeCompare(b.biller);
    });

    const headers = [
      'Year',
      'Month',
      'Developer',
      'Biller',
      'Record Count',
      'CV Matched Count',
      'Total Consumption',
      'Total Bill Amount',
      'Total RFP Amount',
    ];
    const rows = sorted.map((s) => [
      s.year,
      s.month,
      s.developer,
      s.biller,
      s.count,
      s.cvMatched,
      Number(s.consumption.toFixed(2)),
      Number(s.billAmount.toFixed(2)),
      Number(s.rfpAmount.toFixed(2)),
    ]);
    const yearTag = selectedYears.length > 0 ? selectedYears.join('_') : 'all';
    exportRowsToCsv(`Historical_Archive_Monthly_Summary_${yearTag}.csv`, headers, rows);
  };

  const manifestEntries: ArchiveManifestEntry[] = useMemo(
    () =>
      [...(manifest?.entries || [])].sort((a, b) => Number(b.year) - Number(a.year)),
    [manifest]
  );

  return (
    <div className="space-y-4">
      {/* Year Selector & Archive Controls */}
      <div className="rounded-lg border border-slate-200 bg-white p-4">
        <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
          <div>
            <div className="flex items-center gap-2">
              <Archive className="h-4 w-4 text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">
                Multi-Year Historical Archive Explorer
              </h2>
              <a
                href={ARCHIVE_SHEET_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[11px] text-blue-700 hover:underline"
              >
                1JFx...4mc
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Loaded on demand from per-year <span className="font-mono">Archive_YYYY</span> tabs
              (zero impact on daily billing speed). Select one or more years below to inspect or
              export.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadManifestInitial(true)}
              disabled={isLoadingManifest || isLoadingYears}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${
                  isLoadingManifest || isLoadingYears ? 'animate-spin' : ''
                }`}
              />
              Reload Archive
            </button>
            <button
              type="button"
              onClick={handleExportMonthlySummaryCsv}
              disabled={filteredRecords.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <BarChart3 className="h-3.5 w-3.5 text-emerald-700" />
              Export Monthly Summary CSV
            </button>
            <button
              type="button"
              onClick={handleExportDetailCsv}
              disabled={filteredRecords.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Export Filtered CSV ({filteredRecords.length.toLocaleString()})
            </button>
          </div>
        </div>

        {/* Year selector chips */}
        <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <span className="text-xs font-medium text-slate-600">Archive Years:</span>
          {isLoadingManifest ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Reading _Archive_Manifest…
            </span>
          ) : manifestEntries.length === 0 ? (
            <span className="text-xs text-slate-500">
              No Archive_YYYY tabs archived yet. Go to Admin Console → Migration &amp; Cleanup to
              run the Historical Archive migration.
            </span>
          ) : (
            <>
              {manifestEntries.map((entry) => {
                const isSelected = selectedYears.includes(entry.year);
                const isClosed = entry.status === 'Closed_Out';
                const isLocked = entry.status === 'Locked';
                return (
                  <button
                    key={entry.year}
                    type="button"
                    onClick={() => handleToggleYear(entry.year)}
                    disabled={!entry.tabExists || entry.rowCount === 0}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-40 ${
                      isSelected
                        ? 'border-blue-700 bg-blue-700 text-white'
                        : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span className="font-mono font-semibold">{entry.year}</span>
                    <span
                      className={`font-mono text-[11px] tabular-nums ${
                        isSelected ? 'text-blue-100' : 'text-slate-500'
                      }`}
                    >
                      ({entry.rowCount.toLocaleString()})
                    </span>
                    {isClosed ? (
                      <ShieldCheck
                        className={`h-3 w-3 ${isSelected ? 'text-emerald-200' : 'text-emerald-600'}`}
                      />
                    ) : isLocked ? (
                      <Lock className={`h-3 w-3 ${isSelected ? 'text-blue-100' : 'text-slate-400'}`} />
                    ) : null}
                  </button>
                );
              })}

              {manifestEntries.length > 1 && (
                <button
                  type="button"
                  onClick={handleSelectAllArchivedYears}
                  className="rounded-md px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50 whitespace-nowrap shrink-0"
                >
                  Load All Years
                </button>
              )}

              {isLoadingYears && (
                <span className="inline-flex items-center gap-1.5 text-xs text-blue-700">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Loading year rows…
                </span>
              )}
            </>
          )}
        </div>

        {errorMessage && (
          <div className="mt-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
            {errorMessage}
          </div>
        )}
      </div>

      {/* Filters & KPI Strip */}
      {selectedYears.length > 0 && (
        <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3.5">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 gap-4 border-b border-slate-100 pb-3.5 sm:grid-cols-5">
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Matching Rows
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-slate-900">
                {summary.count.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                {summary.uniqueAccounts.toLocaleString()} unique accounts
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Total Bill Amount
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-slate-900">
                {formatPeso(summary.totalAmount)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Total RFP Amount
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-blue-700">
                {formatPeso(summary.totalRfpAmount)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                CV Matched
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-emerald-700">
                {summary.cvMatchedCount.toLocaleString()}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">
                Total Consumption
              </div>
              <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-slate-800">
                {summary.totalConsumption.toLocaleString('en-PH', {
                  maximumFractionDigits: 2,
                })}
              </div>
            </div>
          </div>

          {/* Search & Dropdown Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[240px] flex-1 max-w-md">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Account No, AccntID, Biller, Site, RFP, CV…"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-500">
              <Filter className="h-3.5 w-3.5" />
            </span>

            <select
              value={developerFilter}
              onChange={(e) => setDeveloperFilter(e.target.value)}
              aria-label="Developer Filter"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="ALL">All Developers</option>
              {filterOptions.developers.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>

            <select
              value={billerFilter}
              onChange={(e) => setBillerFilter(e.target.value)}
              aria-label="Biller Filter"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="ALL">All Billers</option>
              {filterOptions.billers.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>

            <select
              value={siteFilter}
              onChange={(e) => setSiteFilter(e.target.value)}
              aria-label="Site Filter"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="ALL">All Sites</option>
              {filterOptions.sites.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>

            <select
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              aria-label="Month Filter"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="ALL">All Months</option>
              {SOA_MONTH_OPTIONS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              aria-label="Archive Status Filter"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
            >
              <option value="ALL">All Statuses</option>
              {filterOptions.statuses.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none ml-auto">
              <input
                type="checkbox"
                checked={hidePromotedToLive}
                onChange={(e) => setHidePromotedToLive(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 accent-blue-700"
              />
              <span>Hide Live 2027 Promoted</span>
            </label>

            <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideCancelled}
                onChange={(e) => setHideCancelled(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 accent-blue-700"
              />
              <span>Hide Cancelled</span>
            </label>
          </div>
        </div>
      )}

      {/* Results Table */}
      <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
        <div className="max-h-[calc(100vh-24rem)] overflow-auto">
          <table className="w-max min-w-full border-separate border-spacing-0 text-left text-xs">
            <thead>
              <tr className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                <th className="sticky top-0 left-0 z-30 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 whitespace-nowrap">
                  Period
                </th>
                <th className="sticky top-0 left-[94px] z-30 border-b border-r border-slate-300 bg-slate-50 px-3 py-2.5 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]">
                  Account No / ID
                </th>
                <th className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 whitespace-nowrap">
                  Developer / Site
                </th>
                <th className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 whitespace-nowrap">
                  Biller
                </th>
                <th className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 text-right whitespace-nowrap">
                  Consumption
                </th>
                <th className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 text-right whitespace-nowrap">
                  Bill Amount
                </th>
                <th className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 whitespace-nowrap">
                  RFP No / Date
                </th>
                <th className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 text-right whitespace-nowrap">
                  RFP Amount
                </th>
                <th className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 whitespace-nowrap">
                  CV No / Date
                </th>
                <th className="sticky top-0 z-20 border-b border-r border-slate-200 bg-slate-50 px-3 py-2.5 whitespace-nowrap">
                  Payment / OR
                </th>
                <th className="sticky top-0 z-20 border-b border-slate-200 bg-slate-50 px-3 py-2.5 whitespace-nowrap">
                  Status / Origin
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pageRecords.length === 0 ? (
                <tr>
                  <td colSpan={11} className="px-6 py-12 text-center text-xs text-slate-500">
                    {isLoadingManifest || isLoadingYears
                      ? 'Loading archived historical records…'
                      : selectedYears.length === 0
                      ? 'Select one or more archive years above to browse historical billing records.'
                      : 'No archived records match your active search or filters.'}
                  </td>
                </tr>
              ) : (
                pageRecords.map((r) => {
                  const safeLink = sanitizeExternalUrl(r.link);
                  return (
                    <tr key={`${r.archiveTabName}-${r.recordKey}-${r.rowIndex}`} className="group hover:bg-blue-50/40">
                      <td className="sticky left-0 z-10 w-[94px] min-w-[94px] border-b border-r border-slate-200 bg-white group-hover:bg-blue-50/40 px-3 py-2 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-900">{r.year}</div>
                        <div className="text-[11px] text-slate-500">{r.month || '—'}</div>
                      </td>
                      <td className="sticky left-[94px] z-10 border-b border-r border-slate-300 bg-white group-hover:bg-blue-50/40 px-3 py-2 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.06)]">
                        <div className="flex items-center gap-1.5">
                          {onOpenAccountLedger ? (
                            <button
                              type="button"
                              onClick={() => onOpenAccountLedger(r.accountNo)}
                              className="font-mono font-semibold text-blue-700 hover:underline text-left"
                              title="Open full Account Ledger"
                            >
                              {r.accountNo || '—'}
                            </button>
                          ) : (
                            <span className="font-mono font-semibold text-slate-900">
                              {r.accountNo || '—'}
                            </span>
                          )}
                          {safeLink && (
                            <a
                              href={safeLink}
                              target="_blank"
                              rel="noreferrer"
                              title="Open SOA / Bill Link"
                              className="text-slate-400 hover:text-blue-700"
                            >
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                        </div>
                        <div className="font-mono text-[10.5px] text-slate-500">
                          {r.accntId || r.referenceId || '—'}
                        </div>
                      </td>
                      <td className="border-b border-r border-slate-200 px-3 py-2 whitespace-nowrap">
                        <div className="font-medium text-slate-900">{r.developer || '—'}</div>
                        <div className="text-[11px] text-slate-500">{r.site || '—'}</div>
                      </td>
                      <td className="border-b border-r border-slate-200 px-3 py-2 whitespace-nowrap text-slate-800">
                        <div>{r.biller || '—'}</div>
                        <div className="text-[10.5px] text-slate-500">{r.type || ''}</div>
                      </td>
                      <td className="border-b border-r border-slate-200 px-3 py-2 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">
                        {r.consumption || '—'}
                      </td>
                      <td className="border-b border-r border-slate-200 px-3 py-2 text-right font-mono font-medium tabular-nums text-slate-900 whitespace-nowrap">
                        {r.amount ? formatPesoDisplay(r.amount) : '—'}
                      </td>
                      <td className="border-b border-r border-slate-200 px-3 py-2 whitespace-nowrap">
                        <div className="font-mono text-slate-900">{r.rfpNo || '—'}</div>
                        <div className="font-mono text-[10.5px] text-slate-500 tabular-nums">
                          {r.rfpDate ? formatDisplayDate(r.rfpDate) : ''}
                        </div>
                      </td>
                      <td className="border-b border-r border-slate-200 px-3 py-2 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">
                        {r.rfpAmount ? formatPesoDisplay(r.rfpAmount) : '—'}
                      </td>
                      <td className="border-b border-r border-slate-200 px-3 py-2 whitespace-nowrap">
                        <div className="font-mono text-slate-900">{r.cvNo || '—'}</div>
                        <div className="font-mono text-[10.5px] text-slate-500 tabular-nums">
                          {r.cvDate ? formatDisplayDate(r.cvDate) : ''}
                        </div>
                      </td>
                      <td className="border-b border-r border-slate-200 px-3 py-2 whitespace-nowrap">
                        <div className="font-mono text-[11px] text-slate-700 tabular-nums">
                          {r.paymentDate ? formatDisplayDate(r.paymentDate) : '—'}
                        </div>
                        {r.orSummary && (
                          <div
                            className="max-w-[180px] truncate text-[10.5px] text-slate-500"
                            title={r.orSummary}
                          >
                            {r.orSummary}
                          </div>
                        )}
                      </td>
                      <td className="border-b border-slate-200 px-3 py-2 whitespace-nowrap">
                        <div
                          className={`text-[11px] font-semibold ${
                            r.isCancelled
                              ? 'text-rose-700'
                              : r.isPromotedToLive
                              ? 'text-blue-700'
                              : 'text-slate-800'
                          }`}
                        >
                          {r.migrationStatus || r.status || 'Archived'}
                        </div>
                        <div className="font-mono text-[10px] text-slate-500">
                          {r.sourceOrigin}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination footer */}
        {filteredRecords.length > PAGE_SIZE && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
            <span className="tabular-nums">
              Showing {((safePage - 1) * PAGE_SIZE + 1).toLocaleString()}–
              {Math.min(safePage * PAGE_SIZE, filteredRecords.length).toLocaleString()} of{' '}
              {filteredRecords.length.toLocaleString()} archived rows
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={safePage <= 1}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <span className="px-2 font-mono tabular-nums">
                Page {safePage} / {totalPages}
              </span>
              <button
                type="button"
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={safePage >= totalPages}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
