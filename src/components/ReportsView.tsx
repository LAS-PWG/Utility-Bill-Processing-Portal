import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Download,
  ExternalLink,
  FileSpreadsheet,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  AccountLedgerRow,
  AccountLookupEntry,
  BillingWorkspaceSnapshot,
  CvOrRecord,
  SOA_MONTH_OPTIONS,
  isNonBillConnectedSoaType,
} from '../types/billing';
import { ArchiveManifestEntry, ArchivedBillRecord } from '../types/archive';
import { PortalUser } from '../types/portal';
import {
  buildAccountHistoricalLedger,
  buildRfpCompositeKey,
  computeAccountAdvanceSummary,
  extractBaseAccountNo,
  fetchBillingWorkspaceSnapshot,
  getAccountSearchText,
  normalizeAccountKey,
  normalizeAccountSearchDigits,
  parseMoneyNumber,
  resolveEbankingLookup,
  sanitizeExternalUrl,
} from '../services/billingService';
import {
  fetchArchiveManifest,
  fetchArchiveYearsOnDemand,
  mergeMigratedWithArchiveRecords,
} from '../services/archiveService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { formatDisplayDate } from '../utils/billingUi';
import { CvReportPanel } from './CvReportPanel';
import { HartReportPanel } from './HartReportPanel';
import { HistoricalArchiveView } from './HistoricalArchiveView';
import { OnlineReportPanel } from './OnlineReportPanel';
import { LedgerAttachmentQrStrip, LedgerQrItem } from './LedgerAttachmentQrStrip';

export type ReportTabKey =
  | 'account_ledger'
  | 'cv_report'
  | 'hart_report'
  | 'online_report'
  | 'historical_archive';

interface ReportsViewProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  initialAccountNo?: string;
  initialReport?: ReportTabKey;
  onReportChange?: (tab: ReportTabKey) => void;
  canViewAccountLedger?: boolean;
  canViewCvReport?: boolean;
  canViewHartReport?: boolean;
  canViewOnlineReport?: boolean;
  canViewHistoricalArchive?: boolean;
  experimentalMode?: boolean;
}

interface AccountDirectoryItem {
  accountKey: string;
  accountNo: string;
  developer: string;
  biller: string;
  site: string;
  lookup?: AccountLookupEntry;
  categoryInfo: {
    category: string;
    smeType: string;
    serviceRate: string;
    usedFor: string;
  };
  historyCount: number;
  activeRfpCount: number;
  hasAdvanceOrCredit: boolean;
  yearsAvailable: string[];
  lastSubmission: string;
  searchHaystack: string;
}

const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

const DEVELOPER_FULL_NAME_MAP: Record<string, string> = {
  TNADC: 'THE NEW APEC DEVELOPMENT CORPORATION',
  'THE NEW APEC DEVELOPMENT CORP': 'THE NEW APEC DEVELOPMENT CORPORATION',
  'THE NEW APEC DEVELOPMENT CORP.': 'THE NEW APEC DEVELOPMENT CORPORATION',
  'THE NEW APEC DEVELOPMENT CORPORATION': 'THE NEW APEC DEVELOPMENT CORPORATION',
  CDC: 'CUMBERLAND DEVELOPMENT CORPORATION',
  'CUMBERLAND DEVELOPMENT CORP': 'CUMBERLAND DEVELOPMENT CORPORATION',
  'CUMBERLAND DEVELOPMENT CORP.': 'CUMBERLAND DEVELOPMENT CORPORATION',
  'CUMBERLAND DEVELOPMENT CORPORATION': 'CUMBERLAND DEVELOPMENT CORPORATION',
  ALC: 'AMANALAND CORPORATION',
  'AMANALAND CORP': 'AMANALAND CORPORATION',
  'AMANALAND CORP.': 'AMANALAND CORPORATION',
  'AMANALAND CORPORATION': 'AMANALAND CORPORATION',
};

const DEVELOPER_DISPLAY_NAME_MAP: Record<string, string> = {
  'THE NEW APEC DEVELOPMENT CORPORATION': 'The New Apec Development Corporation',
  'CUMBERLAND DEVELOPMENT CORPORATION': 'Cumberland Development Corporation',
  'AMANALAND CORPORATION': 'Amanaland Corporation',
};

function resolveDeveloperDisplayName(rawDev: string): string {
  const trimmed = (rawDev || '').trim();
  if (!trimmed) return '—';
  const full = DEVELOPER_FULL_NAME_MAP[trimmed.toUpperCase()] || trimmed.toUpperCase();
  return DEVELOPER_DISPLAY_NAME_MAP[full] || full;
}

function formatLedgerDate(raw: string | undefined): string {
  return formatDisplayDate(raw);
}

function formatPeso(value: number | string | undefined, _withSymbol = false): string {
  const num =
    typeof value === 'number'
      ? value
      : parseMoneyNumber(typeof value === 'string' ? value : '') ?? 0;
  const safeNum = Object.is(num, -0) || Math.abs(num) < 0.0005 ? 0 : num;
  const isNeg = safeNum < 0;
  const formatted = Math.abs(safeNum).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return isNeg ? `-${formatted}` : formatted;
}

function formatPlainCsvMoney(value: string | number | undefined): string {
  if (value === undefined || value === null || value === '') return '';
  const num = typeof value === 'number' ? value : parseMoneyNumber(String(value));
  if (num === null || !Number.isFinite(num)) return '';
  return num.toFixed(2);
}

function parseNumericConsumption(raw: string | undefined): number {
  if (!raw || raw === '—') return 0;
  const cleaned = raw.replace(/,/g, '').replace(/[^0-9.-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function inferAccountCategoryInfo(
  biller: string,
  lookup?: AccountLookupEntry
): {
  category: string;
  smeType: string;
  serviceRate: string;
  usedFor: string;
} {
  const hay = `${lookup?.accountType || ''} ${lookup?.group || ''} ${lookup?.usedFor || ''} ${biller || ''}`.toLowerCase();

  if (hay.includes('streetlight') || hay.includes('street light')) {
    return {
      category: 'ELECTRIC',
      smeType: lookup?.group || 'Streetlights',
      serviceRate: lookup?.serviceRate || 'Commercial',
      usedFor: lookup?.usedFor || lookup?.site || '—',
    };
  }
  if (
    hay.includes('water') ||
    hay.includes('maynilad') ||
    hay.includes('manila water') ||
    hay.includes('primewater') ||
    hay.includes('laguna water') ||
    hay.includes('wd')
  ) {
    return {
      category: 'WATER',
      smeType: lookup?.group || 'Company Use',
      serviceRate: lookup?.serviceRate || 'Commercial',
      usedFor: lookup?.usedFor || lookup?.site || '—',
    };
  }
  return {
    category: (lookup?.accountType || 'ELECTRIC').toUpperCase(),
    smeType: lookup?.group || 'Company Use',
    serviceRate: lookup?.serviceRate || 'Commercial',
    usedFor: lookup?.usedFor || lookup?.site || '—',
  };
}

function normalizeLedgerStatusLabel(status: string): string {
  const low = (status || '').trim().toLowerCase();
  if (!low) return '';
  if (low.includes('cancel')) return 'CANCELLED';
  if (low.includes('settled via advance') || low.includes('adv. settled')) {
    return 'ADV. SETTLED';
  }
  if (low.includes('credit carryover') || low.includes('credit bal')) {
    return 'CREDIT BAL.';
  }
  if (low.includes('zero bill')) return 'ZERO BILL';
  if (low.includes('liquidat')) return 'PAID & LIQUIDATED';
  if (low === 'paid' || low.includes('paid')) return 'PAID';
  if (low.includes('cheque') || low.includes('check') || low.includes('released')) {
    return 'CHEQUE RELEASED';
  }
  if (low.includes('rfp') || low.includes('process') || low.includes('pending')) {
    return 'REQUESTED';
  }
  if (low.includes('queued')) return 'QUEUED ONLINE';
  if (low.includes('no rfp')) return 'WITHOUT RFP';
  return status.toUpperCase();
}

function escapeCsvCell(val: string | number | undefined): string {
  const str = val === undefined || val === null ? '' : String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function ReportsView({
  currentUser,
  dbConfig,
  initialAccountNo,
  initialReport,
  onReportChange,
  canViewAccountLedger = true,
  canViewCvReport = true,
  canViewHartReport = true,
  canViewOnlineReport = true,
  canViewHistoricalArchive = true,
  experimentalMode = false,
}: ReportsViewProps) {
  const [activeReport, setActiveReport] = useState<ReportTabKey>(() => {
    if (initialReport === 'historical_archive' && canViewHistoricalArchive) {
      return 'historical_archive';
    }
    if (initialReport === 'online_report' && canViewOnlineReport) return 'online_report';
    if (initialReport === 'hart_report' && canViewHartReport) return 'hart_report';
    if (initialReport === 'cv_report' && canViewCvReport) return 'cv_report';
    if (initialReport === 'account_ledger' && canViewAccountLedger) return 'account_ledger';
    if (canViewAccountLedger) return 'account_ledger';
    if (canViewCvReport) return 'cv_report';
    if (canViewHartReport) return 'hart_report';
    if (canViewOnlineReport) return 'online_report';
    return 'historical_archive';
  });

  useEffect(() => {
    if (initialReport === 'historical_archive' && canViewHistoricalArchive) {
      setActiveReport('historical_archive');
    } else if (initialReport === 'online_report' && canViewOnlineReport) {
      setActiveReport('online_report');
    } else if (initialReport === 'hart_report' && canViewHartReport) {
      setActiveReport('hart_report');
    } else if (initialReport === 'cv_report' && canViewCvReport) {
      setActiveReport('cv_report');
    } else if (initialReport === 'account_ledger' && canViewAccountLedger) {
      setActiveReport('account_ledger');
    }
  }, [
    initialReport,
    canViewAccountLedger,
    canViewCvReport,
    canViewHartReport,
    canViewOnlineReport,
    canViewHistoricalArchive,
  ]);

  const handleSelectReportTab = (tab: ReportTabKey) => {
    setActiveReport(tab);
    onReportChange?.(tab);
  };

  const resolvedReport: ReportTabKey =
    activeReport === 'historical_archive' && canViewHistoricalArchive
      ? 'historical_archive'
      : activeReport === 'online_report' && canViewOnlineReport
        ? 'online_report'
        : activeReport === 'hart_report' && canViewHartReport
          ? 'hart_report'
          : activeReport === 'cv_report' && canViewCvReport
            ? 'cv_report'
            : canViewAccountLedger
              ? 'account_ledger'
              : canViewCvReport
                ? 'cv_report'
                : canViewHartReport
                  ? 'hart_report'
                  : canViewOnlineReport
                    ? 'online_report'
                    : 'historical_archive';
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // On-demand Historical Archive years for Account Ledger multi-year history
  const [archiveManifestEntries, setArchiveManifestEntries] = useState<ArchiveManifestEntry[]>([]);
  const [includedArchiveYears, setIncludedArchiveYears] = useState<string[]>([]);
  const [archiveRecordsByYear, setArchiveRecordsByYear] = useState<
    Record<string, ArchivedBillRecord[]>
  >({});
  const [isLoadingArchiveYears, setIsLoadingArchiveYears] = useState(false);

  useEffect(() => {
    let active = true;
    fetchArchiveManifest(dbConfig)
      .then((res) => {
        if (!active) return;
        setArchiveManifestEntries(
          (res.entries || [])
            .filter((e) => e.tabExists && e.rowCount > 0)
            .sort((a, b) => Number(b.year) - Number(a.year))
        );
      })
      .catch(() => {
        // Silent fallback if Historical Archive is not yet provisioned
      });
    return () => {
      active = false;
    };
  }, [dbConfig]);

  const handleToggleLedgerArchiveYear = async (year: string) => {
    if (includedArchiveYears.includes(year)) {
      setIncludedArchiveYears((prev) => prev.filter((y) => y !== year));
      return;
    }
    setIncludedArchiveYears((prev) => [...prev, year].sort((a, b) => Number(b) - Number(a)));
    if (!archiveRecordsByYear[year]) {
      setIsLoadingArchiveYears(true);
      try {
        const res = await fetchArchiveYearsOnDemand(dbConfig, [year]);
        setArchiveRecordsByYear((prev) => ({ ...prev, ...res.byYear }));
      } catch {
        setIncludedArchiveYears((prev) => prev.filter((y) => y !== year));
      } finally {
        setIsLoadingArchiveYears(false);
      }
    }
  };

  // Merge on-demand archive years into a derived snapshot for Account Ledger only (zero double-counting)
  const effectiveSnapshot = useMemo<BillingWorkspaceSnapshot | null>(() => {
    if (!snapshot) return null;
    if (includedArchiveYears.length === 0) return snapshot;
    const loadedArchiveRows: ArchivedBillRecord[] = [];
    for (const yr of includedArchiveYears) {
      const list = archiveRecordsByYear[yr];
      if (list?.length) loadedArchiveRows.push(...list);
    }
    if (loadedArchiveRows.length === 0) return snapshot;
    return {
      ...snapshot,
      migratedAll: mergeMigratedWithArchiveRecords(
        snapshot.migratedAll || [],
        loadedArchiveRows,
        snapshot.accountEquivalenceMap
      ),
    };
  }, [snapshot, includedArchiveYears, archiveRecordsByYear]);

  // Left accounts sidebar state
  const [accountSearch, setAccountSearch] = useState(initialAccountNo || '');
  const [accountScope, setAccountScope] = useState<'all' | 'with_history'>('all');
  const [selectedAccountKey, setSelectedAccountKey] = useState<string>(
    initialAccountNo ? normalizeAccountKey(initialAccountNo) : ''
  );

  useEffect(() => {
    if (initialAccountNo) {
      setSelectedAccountKey(normalizeAccountKey(initialAccountNo));
      setAccountSearch(initialAccountNo);
    }
  }, [initialAccountNo]);

  // Right report controls state
  const [selectedYear, setSelectedYear] = useState<string>('ALL');
  const [includeCancelled, setIncludeCancelled] = useState(false);
  const [includeAttachmentQr, setIncludeAttachmentQr] = useState(true);

  const searchInputRef = useRef<HTMLInputElement>(null);

  const loadData = useCallback(
    async (forceRefresh = false) => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const snap = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, { forceRefresh });
        setSnapshot(snap);
      } catch (err) {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to load operational billing data for reports.'
        );
      } finally {
        setIsLoading(false);
      }
    },
    [dbConfig]
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  // Pre-index CV_OR records by (Developer + RFP No) once per snapshot for O(1) ledger builds
  const preindexedCvOrByRfp = useMemo(() => {
    const map = new Map<string, CvOrRecord[]>();
    if (!snapshot) return map;
    for (const rec of snapshot.cvOrAll || []) {
      if (!rec.rfpNo) continue;
      const key = buildRfpCompositeKey(rec.developer, rec.rfpNo);
      const list = map.get(key) || [];
      list.push(rec);
      map.set(key, list);
    }
    return map;
  }, [snapshot]);

  // Build consolidated master account directory from LUT_Accnts + SOA + RFP_Request + Online_Payment + Migrated/Archive
  const allAccounts = useMemo<AccountDirectoryItem[]>(() => {
    if (!snapshot || !effectiveSnapshot) return [];
    const activeSnap = effectiveSnapshot;

    interface Accumulator {
      accountKey: string;
      accountNo: string;
      developer: string;
      biller: string;
      site: string;
      lookup?: AccountLookupEntry;
      historyIds: Set<string>;
      activeRfpNos: Set<string>;
      years: Set<string>;
      lastSubmission: string;
      searchTokens: Set<string>;
    }

    const byKey = new Map<string, Accumulator>();

    const ensureAccount = (
      rawAcc: string,
      meta?: {
        developer?: string;
        biller?: string;
        site?: string;
        lookup?: AccountLookupEntry;
      }
    ): Accumulator | null => {
      const base = extractBaseAccountNo(rawAcc);
      const key = normalizeAccountKey(base);
      if (!key) return null;
      let acc = byKey.get(key);
      if (!acc) {
        acc = {
          accountKey: key,
          accountNo: base,
          developer: '',
          biller: '',
          site: '',
          historyIds: new Set<string>(),
          activeRfpNos: new Set<string>(),
          years: new Set<string>(),
          lastSubmission: '',
          searchTokens: new Set<string>(),
        };
        byKey.set(key, acc);
      }
      if (meta?.lookup && !acc.lookup) acc.lookup = meta.lookup;
      if (meta?.developer && !acc.developer) acc.developer = meta.developer.trim();
      if (meta?.biller && !acc.biller) acc.biller = meta.biller.trim();
      if (meta?.site && !acc.site) acc.site = meta.site.trim();
      return acc;
    };

    const noteSubmission = (acc: Accumulator, dateStr: string) => {
      const s = (dateStr || '').trim();
      if (s && (!acc.lastSubmission || s > acc.lastSubmission)) {
        acc.lastSubmission = s;
      }
    };

    // 1. Seed from LUT_Accnts so EVERY registered utility account appears in the left list
    for (const lu of snapshot.accountLookups || []) {
      const acc = ensureAccount(lu.accountNo, {
        developer: lu.developer,
        biller: lu.payee,
        site: lu.site,
        lookup: lu,
      });
      if (!acc) continue;
      if (lu.compositeAccount) acc.searchTokens.add(lu.compositeAccount);
      if (lu.usedFor) acc.searchTokens.add(lu.usedFor);
      if (lu.group) acc.searchTokens.add(lu.group);
      if (lu.accountType) acc.searchTokens.add(lu.accountType);
      if (lu.serviceRate) acc.searchTokens.add(lu.serviceRate);
    }

    // 2. Enrich from SOA
    for (const soa of snapshot.soaAll || []) {
      const acc = ensureAccount(soa.accountNo, {
        developer: soa.developer,
        biller: soa.payee,
        site: soa.site,
      });
      if (!acc) continue;
      if (!soa.isCancelled) {
        acc.historyIds.add(`soa-${soa.soaId || soa.rowIndex}`);
        if (soa.year) acc.years.add(soa.year);
        if (
          soa.billingTreatment === 'advance_deposit' ||
          soa.billingTreatment === 'partial_advance' ||
          soa.billingTreatment === 'full_advance' ||
          soa.billingTreatment === 'overpayment_credit'
        ) {
          acc.searchTokens.add('advance');
          acc.searchTokens.add('__HAS_ADVANCE__');
        }
      }
      noteSubmission(acc, soa.dateSubmitted);
      if (soa.soaId) acc.searchTokens.add(soa.soaId);
      if (soa.matchedRfpRef) acc.searchTokens.add(soa.matchedRfpRef);
      if (soa.matchedCvNo) acc.searchTokens.add(soa.matchedCvNo);
    }

    // 3. Enrich from RFP_Request
    for (const rfp of snapshot.rfpAll || []) {
      const acc = ensureAccount(rfp.accountNo, {
        developer: rfp.developer,
        biller: rfp.biller,
        site: rfp.site,
      });
      if (!acc) continue;
      if (!rfp.isCancelled) {
        acc.historyIds.add(`rfp-${rfp.requestId || rfp.rfpNo || rfp.rowIndex}`);
        if (rfp.rfpNo) acc.activeRfpNos.add(rfp.rfpNo);
        if (rfp.year) acc.years.add(rfp.year);
        if ((rfp.transactionType || '').toLowerCase().includes('advance')) {
          acc.searchTokens.add('advance');
          acc.searchTokens.add('__HAS_ADVANCE__');
        }
      }
      noteSubmission(acc, rfp.submitted || rfp.rfpDate);
      if (rfp.rfpNo) acc.searchTokens.add(rfp.rfpNo);
      if (rfp.cvNumber) acc.searchTokens.add(rfp.cvNumber);
      if (rfp.requestId) acc.searchTokens.add(rfp.requestId);
      if (rfp.expectedEbanking) acc.searchTokens.add(rfp.expectedEbanking);
    }

    // 4. Enrich from Online_Payment
    for (const op of snapshot.onlinePaymentRows || []) {
      const acc = ensureAccount(op.accountNo, {
        developer: op.developer,
        biller: op.payee,
      });
      if (!acc) continue;
      if (op.soaId) acc.searchTokens.add(op.soaId);
      if (op.year) acc.years.add(op.year);
    }

    // 5. Enrich from Migrated_Bills_2026 + any enabled on-demand Archive_YYYY tabs
    for (const mig of activeSnap.migratedAll || []) {
      const acc = ensureAccount(mig.accountNo, {
        developer: mig.developer,
        biller: mig.biller,
        site: mig.site,
      });
      if (!acc) continue;
      acc.historyIds.add(`mig-${mig.referenceId || mig.rowIndex}`);
      if (mig.year) acc.years.add(mig.year);
      if (mig.rfpNo) acc.searchTokens.add(mig.rfpNo);
      if (mig.cvNo) acc.searchTokens.add(mig.cvNo);
    }

    const list: AccountDirectoryItem[] = [];
    for (const acc of byKey.values()) {
      const categoryInfo = inferAccountCategoryInfo(acc.biller, acc.lookup);
      const yearsAvailable = Array.from(acc.years)
        .filter(Boolean)
        .sort((a, b) => Number(b) - Number(a));
      const haystackParts = [
        acc.accountNo,
        acc.lookup?.accntId || '',
        acc.lookup?.accountNoAlt || '',
        getAccountSearchText(acc.accountNo, activeSnap),
        acc.developer,
        resolveDeveloperDisplayName(acc.developer),
        acc.biller,
        acc.site,
        categoryInfo.category,
        categoryInfo.smeType,
        categoryInfo.serviceRate,
        categoryInfo.usedFor,
        ...Array.from(acc.searchTokens),
      ];
      const hasAdvanceOrCredit = acc.searchTokens.has('__HAS_ADVANCE__');
      list.push({
        accountKey: acc.accountKey,
        accountNo: acc.accountNo,
        developer: acc.developer,
        biller: acc.biller,
        site: acc.site,
        lookup: acc.lookup,
        categoryInfo,
        historyCount: acc.historyIds.size,
        activeRfpCount: acc.activeRfpNos.size,
        hasAdvanceOrCredit,
        yearsAvailable,
        lastSubmission: acc.lastSubmission,
        searchHaystack: haystackParts.join(' ').toLowerCase(),
      });
    }

    // Sort: accounts with history first (optional tie-breaker), then Developer → Payee → Account No
    return list.sort((a, b) => {
      const devA = (a.developer || 'zzz').toLowerCase();
      const devB = (b.developer || 'zzz').toLowerCase();
      if (devA !== devB) return devA.localeCompare(devB);
      const billA = (a.biller || 'zzz').toLowerCase();
      const billB = (b.biller || 'zzz').toLowerCase();
      if (billA !== billB) return billA.localeCompare(billB);
      return a.accountNo.localeCompare(b.accountNo, undefined, { numeric: true });
    });
  }, [effectiveSnapshot, snapshot]);

  const accountsWithHistoryCount = useMemo(
    () => allAccounts.filter((a) => a.historyCount > 0).length,
    [allAccounts]
  );

  // Smart multi-token search across Account No, Alt Account No (CAN), AccntID, Developer, Biller, Site, Used For, RFP No, CV No
  const filteredAccounts = useMemo(() => {
    const tokens = accountSearch
      .trim()
      .toLowerCase()
      .split(/[\s,]+/)
      .filter(Boolean);

    return allAccounts.filter((acc) => {
      if (accountScope === 'with_history' && acc.historyCount === 0) return false;
      if (tokens.length === 0) return true;
      return tokens.every((tok) => {
        if (acc.searchHaystack.includes(tok)) return true;
        const compact = normalizeAccountSearchDigits(tok);
        return compact.length >= 3 && acc.searchHaystack.includes(compact);
      });
    });
  }, [allAccounts, accountSearch, accountScope]);

  // Auto-select first account with history (or first overall) on initial load
  useEffect(() => {
    if (allAccounts.length === 0) return;
    if (selectedAccountKey && allAccounts.some((a) => a.accountKey === selectedAccountKey)) {
      return;
    }
    const preferred = allAccounts.find((a) => a.historyCount > 0) || allAccounts[0];
    if (preferred) {
      setSelectedAccountKey(preferred.accountKey);
      setSelectedYear(preferred.yearsAvailable[0] || String(new Date().getFullYear()));
    }
  }, [allAccounts, selectedAccountKey]);

  const selectedAccount = useMemo(
    () => allAccounts.find((a) => a.accountKey === selectedAccountKey) || null,
    [allAccounts, selectedAccountKey]
  );

  const handleSelectAccount = (acc: AccountDirectoryItem) => {
    setSelectedAccountKey(acc.accountKey);
    // Default to the account's most recent year so it renders in the crisp 12-month Jan-Dec attachment format
    if (acc.yearsAvailable.length > 0) {
      setSelectedYear(acc.yearsAvailable[0]);
    } else {
      setSelectedYear(String(new Date().getFullYear()));
    }
  };

  const handleClearSearch = () => {
    setAccountSearch('');
    searchInputRef.current?.focus();
  };

  // Build full historical ledger for the selected account (includes any toggled Archive_YYYY years)
  const fullAccountLedger = useMemo<AccountLedgerRow[]>(() => {
    if (!effectiveSnapshot || !selectedAccount) return [];
    return buildAccountHistoricalLedger(
      selectedAccount.accountNo,
      effectiveSnapshot,
      undefined,
      preindexedCvOrByRfp,
      { includeCancelled }
    );
  }, [effectiveSnapshot, selectedAccount, preindexedCvOrByRfp, includeCancelled]);

  // Determine available year pills for the selected account
  const accountYears = useMemo(() => {
    const set = new Set<string>();
    for (const row of fullAccountLedger) {
      if (row.year) set.add(row.year);
    }
    if (selectedAccount) {
      for (const y of selectedAccount.yearsAvailable) set.add(y);
    }
    if (set.size === 0) set.add(String(new Date().getFullYear()));
    return Array.from(set).sort((a, b) => Number(b) - Number(a));
  }, [fullAccountLedger, selectedAccount]);

  // Filter ledger rows by chosen year (or ALL)
  const scopedLedgerRows = useMemo(() => {
    if (selectedYear === 'ALL') return fullAccountLedger;
    return fullAccountLedger.filter((r) => r.year === selectedYear);
  }, [fullAccountLedger, selectedYear]);

  // Separate regular monthly Utility Bills / Advances from Non-Bill SOA entries (Fees, Surcharges, Penalties, etc.)
  const billScopedRows = useMemo(
    () => scopedLedgerRows.filter((r) => !isNonBillConnectedSoaType(r.transactionType)),
    [scopedLedgerRows]
  );

  const nonBillScopedRows = useMemo(
    () => scopedLedgerRows.filter((r) => isNonBillConnectedSoaType(r.transactionType)),
    [scopedLedgerRows]
  );

  // Build 12-month display rows (exact Jan-Dec RFP attachment format for regular Utility Bills / Advances when a single year is selected)
  const displayRows = useMemo<
    Array<{
      rowKey: string;
      monthLabel: string;
      yearLabel: string;
      entry: AccountLedgerRow | null;
    }>
  >(() => {
    if (selectedYear === 'ALL') {
      return billScopedRows.map((entry) => ({
        rowKey: entry.id,
        monthLabel: entry.month || '—',
        yearLabel: entry.year || '—',
        entry,
      }));
    }

    const rows: Array<{
      rowKey: string;
      monthLabel: string;
      yearLabel: string;
      entry: AccountLedgerRow | null;
    }> = [];

    for (const monthName of SOA_MONTH_OPTIONS) {
      const matches = billScopedRows.filter(
        (r) => (r.month || '').trim().toLowerCase() === monthName.toLowerCase()
      );
      if (matches.length === 0) {
        rows.push({
          rowKey: `${selectedYear}-${monthName}-empty`,
          monthLabel: monthName,
          yearLabel: selectedYear,
          entry: null,
        });
      } else {
        matches.forEach((entry, idx) => {
          rows.push({
            rowKey: `${selectedYear}-${monthName}-${entry.id}-${idx}`,
            monthLabel: monthName,
            yearLabel: entry.year || selectedYear,
            entry,
          });
        });
      }
    }

    // Append any rows with non-standard/blank month so nothing is ever hidden
    const knownMonths = new Set<string>(SOA_MONTH_OPTIONS.map((m) => m.toLowerCase()));
    const extras = billScopedRows.filter(
      (r) => !knownMonths.has((r.month || '').trim().toLowerCase())
    );
    for (const entry of extras) {
      rows.push({
        rowKey: `extra-${entry.id}`,
        monthLabel: entry.month || '—',
        yearLabel: entry.year || selectedYear,
        entry,
      });
    }

    return rows;
  }, [billScopedRows, selectedYear]);

  // Account-wide and period-scoped advance / credit summary (utility bills & advance deposits only)
  const accountAdvanceSummary = useMemo(
    () =>
      computeAccountAdvanceSummary(
        fullAccountLedger.filter((r) => !isNonBillConnectedSoaType(r.transactionType))
      ),
    [fullAccountLedger]
  );

  const scopedAdvanceSummary = useMemo(
    () => computeAccountAdvanceSummary(billScopedRows),
    [billScopedRows]
  );

  // Compute summary totals matching the RFP attachment ledger footer (separating Regular Bills vs Non-Bill SOAs)
  const ledgerTotals = useMemo(() => {
    let totalRequested = 0;
    let totalPaid = 0;
    let totalBillAmount = 0;
    let totalNonBillAmount = 0;
    let totalConsumption = 0;
    let lastSub = selectedAccount?.lastSubmission || '';

    for (const e of scopedLedgerRows) {
      if (e.isCancelled) continue;
      const amt = parseMoneyNumber(e.amount) ?? 0;
      const isNonBill = isNonBillConnectedSoaType(e.transactionType);
      if (isNonBill) {
        totalNonBillAmount += amt;
      } else {
        totalBillAmount += amt;
        totalConsumption += parseNumericConsumption(e.consumption);
      }
      const stLow = (e.status || '').toLowerCase();
      const hasRfp = Boolean(e.rfpNo && e.rfpNo !== '—');
      if (hasRfp || stLow.includes('rfp') || stLow.includes('request')) {
        totalRequested += amt;
      }
      if (stLow.includes('paid') || stLow.includes('liquidat') || Boolean(e.paymentDate)) {
        totalPaid += amt;
      }
      if (e.siteSubDate && (!lastSub || e.siteSubDate > lastSub)) {
        lastSub = e.siteSubDate;
      }
    }

    const totalCombinedAmount = totalBillAmount + totalNonBillAmount;

    return {
      totalRequested,
      totalPaid,
      totalBillAmount,
      totalNonBillAmount,
      totalCombinedAmount,
      totalConsumption,
      lastSubmission: lastSub,
      totalAdvanceDeposited: scopedAdvanceSummary.totalAdvanceDeposited,
      totalAdvanceApplied: scopedAdvanceSummary.totalAdvanceApplied,
      currentAdvanceBalance: accountAdvanceSummary.currentAdvanceBalance,
    };
  }, [scopedLedgerRows, selectedAccount, scopedAdvanceSummary, accountAdvanceSummary]);

  // Actual disbursement records with RFP / CV / Payment details for the breakdown section
  const disbursementTrailRows = useMemo(
    () =>
      scopedLedgerRows.filter(
        (r) =>
          (r.rfpNo && r.rfpNo !== '—') ||
          (r.cvNo && r.cvNo !== '—') ||
          Boolean(r.paymentDate) ||
          Boolean(r.onlinePaymentStatus) ||
          Boolean(r.orSummary) ||
          (r.orReceipts && r.orReceipts.length > 0)
      ),
    [scopedLedgerRows]
  );

  // Format E-Banking display using full Account Name + Account Number (matching portal RFP standard)
  const formatPayTypeDetail = useCallback(
    (entry: AccountLedgerRow): { primary: string; secondary: string } => {
      const payType = (entry.payType || '').trim();
      const isEbank =
        payType.toLowerCase().includes('ebank') ||
        payType.toLowerCase().includes('e-bank') ||
        Boolean(entry.expectedEbanking);

      if (isEbank) {
        const matched = resolveEbankingLookup(
          snapshot?.ebankingLookups,
          entry.expectedEbanking
        );
        const acctName = matched?.accountName || entry.expectedEbanking || '';
        const acctNo = matched?.accountNo || '';
        const secondary = [acctName, acctNo ? `(${acctNo})` : ''].filter(Boolean).join(' ');
        return {
          primary: entry.isOnlineLiquidation ? 'E-Banking · Online Liq.' : 'E-Banking',
          secondary,
        };
      }

      if (entry.isOnlineLiquidation) {
        return {
          primary: payType || 'Online Liquidation',
          secondary: entry.onlinePaymentStatus ? `Online: ${entry.onlinePaymentStatus}` : '',
        };
      }

      if (payType) {
        return {
          primary: payType,
          secondary: entry.rfpCategory && entry.rfpCategory !== 'Regular' ? entry.rfpCategory : '',
        };
      }

      if (entry.onlinePaymentStatus) {
        return {
          primary: entry.onlinePayType || 'Online',
          secondary: entry.onlinePaymentStatus,
        };
      }

      return { primary: '', secondary: '' };
    },
    [snapshot?.ebankingLookups]
  );

  const handleExportCsv = () => {
    if (!selectedAccount) return;
    const headers = [
      'Account No',
      'Account Name (Developer)',
      'Provider (Biller)',
      'Site',
      'Category',
      'SME Type',
      'Service Rate',
      'Used For',
      'Month',
      'Year',
      'Ledger Section',
      'Transaction Type',
      'SOA ID',
      'From',
      'To',
      'Due Date',
      'Site Sub Date',
      'Consumption',
      'Current Charge',
      'Arrear / Prior Credit',
      'Amount (Net Due)',
      'Billing Treatment',
      'Advance Deposit',
      'Advance Applied',
      'Running Adv. Balance',
      'RFP No',
      'RFP Date',
      'RFP Category',
      'RFP Pay Type',
      'E-Banking Account Name & No',
      'CV Number',
      'CV Date',
      'CV Date Received',
      'Payment Date',
      'OR / Receipt Details',
      'Online Payment Status',
      'Status',
      'Source Tab',
    ];

    const buildCsvRow = (
      monthLabel: string,
      yearLabel: string,
      sectionLabel: string,
      e: AccountLedgerRow | null
    ) => {
      const payMeta = e ? formatPayTypeDetail(e) : { primary: '', secondary: '' };
      const orDetails = e?.orReceipts?.length
        ? e.orReceipts
            .map((o) =>
              [
                o.receiptType,
                o.receiptNo ? `#${o.receiptNo}` : '',
                o.receiptDate ? `(${o.receiptDate})` : '',
                o.amount ? formatPeso(o.amount, true) : '',
              ]
                .filter(Boolean)
                .join(' ')
            )
            .join(' | ')
        : e?.orSummary || '';

      return [
        selectedAccount.accountNo,
        resolveDeveloperDisplayName(selectedAccount.developer),
        selectedAccount.biller || '',
        selectedAccount.site || '',
        selectedAccount.categoryInfo.category,
        selectedAccount.categoryInfo.smeType,
        selectedAccount.categoryInfo.serviceRate,
        selectedAccount.categoryInfo.usedFor,
        monthLabel,
        yearLabel,
        sectionLabel,
        e?.transactionType || '',
        e?.soaId || '',
        e?.cycleFrom || '',
        e?.cycleTo || '',
        e?.dueDate || '',
        e?.siteSubDate || '',
        e && e.consumption !== '—' ? e.consumption : '',
        formatPlainCsvMoney(e?.currentCharge),
        formatPlainCsvMoney(e?.arrearAmount),
        formatPlainCsvMoney(e?.amount),
        e?.billingTreatment || '',
        e && (e.advanceDeposit ?? 0) > 0 ? (e.advanceDeposit ?? 0).toFixed(2) : '',
        e && (e.advanceApplied ?? 0) > 0 ? (e.advanceApplied ?? 0).toFixed(2) : '',
        e ? (e.runningAdvanceBalance ?? 0).toFixed(2) : '',
        e && e.rfpNo !== '—' ? e.rfpNo : '',
        e?.rfpDate || '',
        e?.rfpCategory || '',
        payMeta.primary,
        payMeta.secondary,
        e && e.cvNo !== '—' ? e.cvNo : '',
        e?.cvDate || '',
        e?.cvReceivedDate || '',
        e?.paymentDate || '',
        orDetails,
        e?.onlinePaymentStatus || '',
        e ? normalizeLedgerStatusLabel(e.status) : '',
        e?.source || '',
      ]
        .map(escapeCsvCell)
        .join(',');
    };

    const csvRows = [headers.map(escapeCsvCell).join(',')];
    for (const row of displayRows) {
      csvRows.push(buildCsvRow(row.monthLabel, row.yearLabel, 'Utility Bill', row.entry));
    }
    for (const nb of nonBillScopedRows) {
      csvRows.push(
        buildCsvRow(
          nb.month || '—',
          nb.year || (selectedYear === 'ALL' ? '—' : selectedYear),
          'Non-Bill SOA',
          nb
        )
      );
    }

    const blob = new Blob(['\uFEFF' + csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeAcc = selectedAccount.accountNo.replace(/[^a-zA-Z0-9_-]+/g, '_');
    a.download = `Account_Ledger_${safeAcc}_${selectedYear}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrintLedger = () => {
    window.print();
  };

  return (
    <main className="mx-auto max-w-[1680px] px-4 py-5 sm:px-6 lg:px-8">
      {/* ==================== PAGE HEADER & REPORT SWITCHER (SCREEN ONLY) ==================== */}
      <div
        className={`rfp-print-hide mb-4 flex flex-col justify-between gap-3 border-b border-slate-200 pb-3 sm:flex-row ${
          experimentalMode ? 'sm:items-center' : 'pb-4 sm:items-end'
        }`}
      >
        <div>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            {!experimentalMode && (
              <>
                <span>Reports</span>
                <span aria-hidden="true">·</span>
                <span>
                  {resolvedReport === 'historical_archive'
                    ? 'Historical Archive'
                    : resolvedReport === 'online_report'
                    ? 'Online Payment Report'
                    : resolvedReport === 'hart_report'
                    ? 'HART Report'
                    : resolvedReport === 'cv_report'
                    ? 'CV Report'
                    : 'Account Historical Ledger'}
                </span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span className="tabular-nums">{allAccounts.length} registered accounts</span>
            {snapshot?.loadedAt && (
              <>
                <span aria-hidden="true">·</span>
                <span>Synced {new Date(snapshot.loadedAt).toLocaleTimeString()}</span>
              </>
            )}
          </div>
          {!experimentalMode && (
            <h1 className="mt-1 text-xl font-semibold tracking-tight text-slate-900">
              {resolvedReport === 'historical_archive'
                ? 'Historical Archive'
                : resolvedReport === 'online_report'
                ? 'Online Payment Report'
                : resolvedReport === 'hart_report'
                ? 'HART Report'
                : resolvedReport === 'cv_report'
                ? 'CV Report'
                : 'Account Historical Ledger'}
            </h1>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadData(true)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>

          {resolvedReport === 'account_ledger' && (
            <>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={!selectedAccount}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV
              </button>

              <button
                type="button"
                onClick={handlePrintLedger}
                disabled={!selectedAccount}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <Printer className="h-3.5 w-3.5" />
                Print Ledger
              </button>
            </>
          )}
        </div>
      </div>

      {/* Error State */}
      {loadError && (
        <div className="rfp-print-hide mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800 flex items-center justify-between gap-3">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadData(true)}
            className="font-semibold underline whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {/* ==================== HISTORICAL ARCHIVE / CV REPORT / ACCOUNT LEDGER ==================== */}
      {resolvedReport === 'historical_archive' ? (
        <HistoricalArchiveView
          dbConfig={dbConfig}
          snapshot={snapshot}
          onOpenAccountLedger={
            canViewAccountLedger
              ? (accountNo) => {
                  setSelectedAccountKey(normalizeAccountKey(accountNo));
                  setAccountSearch(accountNo);
                  setSelectedYear('ALL');
                  handleSelectReportTab('account_ledger');
                }
              : undefined
          }
        />
      ) : resolvedReport === 'online_report' ? (
        <OnlineReportPanel
          snapshot={snapshot}
          dbConfig={dbConfig}
          loading={isLoading}
          onRefresh={() => void loadData(true)}
        />
      ) : resolvedReport === 'hart_report' ? (
        <HartReportPanel snapshot={snapshot} dbConfig={dbConfig} isLoading={isLoading} />
      ) : resolvedReport === 'cv_report' ? (
        <CvReportPanel snapshot={snapshot} dbConfig={dbConfig} isLoading={isLoading} />
      ) : (
      /* ==================== 2-PANE WORKSPACE: SMALL LEFT ACCOUNTS PANEL + RIGHT LEDGER REPORT ==================== */
      <div className="flex flex-col gap-5 lg:flex-row lg:items-start">
        {/* SMALL LEFT PANEL: ALL ACCOUNTS WITH SMART SEARCH & CLEAR SEARCH (SCREEN ONLY) */}
        <aside className="rfp-print-hide w-full shrink-0 rounded-lg border border-slate-200 bg-white lg:sticky lg:top-20 lg:w-[296px] xl:w-[324px] flex flex-col max-h-[calc(100vh-7rem)] overflow-hidden">
          <div className="border-b border-slate-200 p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-semibold text-slate-900">All Accounts</h2>
              <span className="text-[11px] text-slate-500 tabular-nums">
                {filteredAccounts.length} / {allAccounts.length}
              </span>
            </div>

            {/* Smart Search Input + Clear Search */}
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                value={accountSearch}
                onChange={(e) => setAccountSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filteredAccounts.length > 0) {
                    e.preventDefault();
                    const qNorm = normalizeAccountKey(accountSearch);
                    const qCompact = normalizeAccountSearchDigits(accountSearch);
                    const qLower = accountSearch.trim().toLowerCase();
                    const exact = qLower
                      ? filteredAccounts.find(
                          (acc) =>
                            acc.accountNo.trim().toLowerCase() === qLower ||
                            (qNorm && acc.accountKey === qNorm) ||
                            (acc.lookup?.accntId || '').trim().toLowerCase() === qLower ||
                            (acc.lookup?.accountNoAlt || '').trim().toLowerCase() === qLower ||
                            (qCompact &&
                              normalizeAccountSearchDigits(acc.lookup?.accountNoAlt || '') === qCompact)
                        )
                      : undefined;
                    handleSelectAccount(exact || filteredAccounts[0]);
                  } else if (e.key === 'Escape' && accountSearch) {
                    e.preventDefault();
                    handleClearSearch();
                  }
                }}
                placeholder="Smart search acct, payee, site, RFP, CV… (Enter to select)"
                aria-label="Smart search accounts"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-14 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600"
              />
              {accountSearch && (
                <button
                  type="button"
                  onClick={handleClearSearch}
                  aria-label="Clear account search"
                  title="Clear search (Esc)"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  <X className="h-3 w-3" />
                  Clear
                </button>
              )}
            </div>

            {/* Compact Scope Filter */}
            <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setAccountScope('all')}
                className={`rounded px-2 py-1 font-medium transition-colors whitespace-nowrap ${
                  accountScope === 'all'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                All ({allAccounts.length})
              </button>
              <button
                type="button"
                onClick={() => setAccountScope('with_history')}
                className={`rounded px-2 py-1 font-medium transition-colors whitespace-nowrap ${
                  accountScope === 'with_history'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                With History ({accountsWithHistoryCount})
              </button>
            </div>
          </div>

          {/* Scrollable Accounts List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {isLoading && allAccounts.length === 0 ? (
              <div className="p-3 space-y-2.5">
                {Array.from({ length: 8 }).map((_, idx) => (
                  <div key={idx} className="space-y-1.5 py-1 animate-pulse">
                    <div className="h-3.5 w-32 rounded bg-slate-200" />
                    <div className="h-3 w-44 rounded bg-slate-100" />
                  </div>
                ))}
              </div>
            ) : filteredAccounts.length === 0 ? (
              <div className="p-5 text-center space-y-2.5">
                <p className="text-xs font-medium text-slate-700">No matching accounts</p>
                <p className="text-[11px] text-slate-500">
                  Try another account number, payee, developer, site, RFP, or CV keyword.
                </p>
                {(accountSearch || accountScope !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setAccountSearch('');
                      setAccountScope('all');
                      searchInputRef.current?.focus();
                    }}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                  >
                    <X className="h-3 w-3" />
                    Clear Search
                  </button>
                )}
              </div>
            ) : (
              filteredAccounts.map((acc) => {
                const isSelected = acc.accountKey === selectedAccountKey;
                return (
                  <button
                    key={acc.accountKey}
                    type="button"
                    onClick={() => handleSelectAccount(acc)}
                    className={`w-full text-left px-3 py-2.5 transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-blue-700 ${
                      isSelected
                        ? 'bg-blue-50/80 text-slate-950'
                        : 'bg-white text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span
                        className={`font-mono text-xs truncate ${
                          isSelected ? 'font-bold text-blue-700' : 'font-semibold text-slate-900'
                        }`}
                      >
                        {acc.accountNo}
                      </span>
                      <span className="flex items-center gap-1.5 text-[10.5px] text-slate-500 tabular-nums shrink-0">
                        {acc.hasAdvanceOrCredit && (
                          <span className="font-semibold text-blue-700">Adv</span>
                        )}
                        <span>{acc.historyCount > 0 ? `${acc.historyCount} rec` : 'No bills'}</span>
                      </span>
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-slate-600">
                      <span>{acc.biller || 'No biller'}</span>
                      {acc.developer && (
                        <>
                          <span className="mx-1 text-slate-400" aria-hidden="true">
                            ·
                          </span>
                          <span>{acc.developer}</span>
                        </>
                      )}
                    </div>
                    {(acc.site || acc.categoryInfo.usedFor !== '—') && (
                      <div className="mt-0.5 truncate text-[10.5px] text-slate-500">
                        {acc.site && <span>{acc.site}</span>}
                        {acc.site && acc.categoryInfo.usedFor !== '—' && (
                          <span className="mx-1 text-slate-400" aria-hidden="true">
                            ·
                          </span>
                        )}
                        {acc.categoryInfo.usedFor !== '—' && (
                          <span>{acc.categoryInfo.usedFor}</span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* ==================== RIGHT PANEL: ACCOUNT LEDGER REPORT ==================== */}
        <section className="min-w-0 flex-1 space-y-3">
          {!selectedAccount ? (
            <div className="rounded-lg border border-slate-200 bg-white p-10 text-center">
              <p className="text-sm font-medium text-slate-900">
                {isLoading ? 'Loading utility accounts…' : 'Select an account from the left panel'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Choose any account to view its historical ledger with complete RFP, CV, and payment
                details.
              </p>
            </div>
          ) : (
            <>
              {/* Report Filter Controls Bar (Screen Only) */}
              <div className="rfp-print-hide flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-slate-600">Ledger Period:</span>
                  <div className="flex flex-wrap items-center gap-1 rounded-md bg-slate-100 p-0.5">
                    {accountYears.map((yr) => (
                      <button
                        key={yr}
                        type="button"
                        onClick={() => setSelectedYear(yr)}
                        className={`rounded px-2.5 py-1 text-xs font-medium tabular-nums transition-colors whitespace-nowrap ${
                          selectedYear === yr
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {yr}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setSelectedYear('ALL')}
                      className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        selectedYear === 'ALL'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      All Years
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
                  {archiveManifestEntries.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500">
                        <Archive className="h-3 w-3 text-blue-700" />
                        Archive:
                      </span>
                      {archiveManifestEntries.map((entry) => {
                        const active = includedArchiveYears.includes(entry.year);
                        return (
                          <button
                            key={entry.year}
                            type="button"
                            onClick={() => void handleToggleLedgerArchiveYear(entry.year)}
                            className={`rounded border px-2 py-0.5 font-mono text-[11px] font-medium transition-colors whitespace-nowrap ${
                              active
                                ? 'border-blue-700 bg-blue-700 text-white'
                                : 'border-slate-300 bg-white text-slate-600 hover:bg-slate-50'
                            }`}
                            title={
                              active
                                ? `Hide Archive_${entry.year} from Account Ledger`
                                : `Load Archive_${entry.year} on demand (${entry.rowCount.toLocaleString()} rows)`
                            }
                          >
                            {active ? `✓ ${entry.year}` : `+ ${entry.year}`}
                          </button>
                        );
                      })}
                      {isLoadingArchiveYears && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-700" />
                      )}
                    </div>
                  )}
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeCancelled}
                      onChange={(e) => setIncludeCancelled(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                    />
                    <span>Include cancelled RFPs</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeAttachmentQr}
                      onChange={(e) => setIncludeAttachmentQr(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                    />
                    <span>Include Attachment QR</span>
                  </label>
                  <span className="tabular-nums text-[11px] text-slate-500">
                    {scopedLedgerRows.length} historical record
                    {scopedLedgerRows.length === 1 ? '' : 's'}
                  </span>
                </div>
              </div>

              {/* ==================== PRINTABLE ACCOUNT LEDGER FORM SHEET ==================== */}
              <div className="rfp-print-root">
                <div className="report-print-sheet rounded-lg border-2 border-neutral-300 bg-white p-4 sm:p-5 text-neutral-950 shadow-sm space-y-3">
                  {/* EXACT RFP ATTACHMENT LEDGER HEADER LINE */}
                  <div className="flex flex-wrap items-baseline justify-between gap-2 px-0.5">
                    <div className="flex flex-wrap items-baseline gap-2.5">
                      <span className="font-mono text-sm font-bold text-neutral-950">
                        {selectedAccount.accountNo}
                      </span>
                      {selectedAccount.site && (
                        <span className="text-xs text-neutral-600">
                          Site: <strong className="text-neutral-900">{selectedAccount.site}</strong>
                        </span>
                      )}
                      <span className="text-xs text-neutral-600">
                        Period:{' '}
                        <strong className="text-neutral-900">
                          {selectedYear === 'ALL' ? 'All Years' : selectedYear}
                        </strong>
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-neutral-800">
                      Last Submission{' '}
                      <span className="ml-2 font-mono font-bold text-neutral-950 tabular-nums">
                        {formatLedgerDate(ledgerTotals.lastSubmission) || '—'}
                      </span>
                    </div>
                  </div>

                  {/* EXACT RFP ATTACHMENT LEDGER CORPORATE ACCOUNT HEADER TABLE */}
                  <table className="w-full border-collapse border border-neutral-800 text-center text-[11px]">
                    <tbody>
                      <tr className="bg-neutral-800 text-white font-semibold">
                        <td colSpan={2} className="border border-neutral-700 py-1 px-2 w-[50%]">
                          Account Name
                        </td>
                        <td colSpan={2} className="border border-neutral-700 py-1 px-2 w-[50%]">
                          Provider
                        </td>
                      </tr>
                      <tr className="bg-white font-semibold text-neutral-950">
                        <td colSpan={2} className="border border-neutral-800 py-1 px-2">
                          {resolveDeveloperDisplayName(selectedAccount.developer)}
                        </td>
                        <td colSpan={2} className="border border-neutral-800 py-1 px-2">
                          {selectedAccount.biller || '—'}
                        </td>
                      </tr>
                      <tr className="bg-neutral-800 text-white font-semibold">
                        <td className="border border-neutral-700 py-1 px-2 w-[15%]">Category</td>
                        <td className="border border-neutral-700 py-1 px-2 w-[25%]">SME Type</td>
                        <td className="border border-neutral-700 py-1 px-2 w-[15%]">
                          Service Rate
                        </td>
                        <td className="border border-neutral-700 py-1 px-2 w-[45%]">Used for</td>
                      </tr>
                      <tr className="bg-white font-medium text-neutral-950">
                        <td className="border border-neutral-800 py-1 px-2 uppercase">
                          {selectedAccount.categoryInfo.category}
                        </td>
                        <td className="border border-neutral-800 py-1 px-2">
                          {selectedAccount.categoryInfo.smeType}
                        </td>
                        <td className="border border-neutral-800 py-1 px-2">
                          {selectedAccount.categoryInfo.serviceRate}
                        </td>
                        <td className="border border-neutral-800 py-1 px-2">
                          {selectedAccount.categoryInfo.usedFor}
                        </td>
                      </tr>
                    </tbody>
                  </table>

                  {/* EXTENDED LEDGER TABLE: RFP ATTACHMENT FORMAT + ACTUAL RFP, CV & PAYMENT DETAILS */}
                  <div className="overflow-x-auto border border-neutral-800">
                    <table className="report-ledger-table w-full border-collapse text-[10.5px] leading-snug">
                      <thead>
                        {/* Grouped Section Header Band */}
                        <tr className="bg-neutral-900 text-white text-[9.5px] font-semibold">
                          <th
                            colSpan={2}
                            className="sticky left-0 z-20 bg-neutral-900 border border-neutral-700 py-1 px-2 text-left report-sticky-shadow"
                          >
                            Account Billing History
                          </th>
                          <th
                            colSpan={8}
                            className="border border-neutral-700 py-1 px-2 text-left"
                          >
                            Billing Cycle, Amounts &amp; Advances
                          </th>
                          <th
                            colSpan={2}
                            className="border border-neutral-700 py-1 px-2 text-left"
                          >
                            RFP Details
                          </th>
                          <th
                            colSpan={2}
                            className="border border-neutral-700 py-1 px-2 text-left"
                          >
                            CV Details
                          </th>
                          <th
                            colSpan={3}
                            className="border border-neutral-700 py-1 px-2 text-left"
                          >
                            Payment Details
                          </th>
                        </tr>
                        {/* Exact Column Headers */}
                        <tr className="bg-neutral-800 text-white font-semibold">
                          <th className="sticky left-0 z-20 w-[96px] min-w-[96px] bg-neutral-800 border border-neutral-700 py-1 px-1.5 text-left">
                            Month
                          </th>
                          <th className="sticky left-[96px] z-20 w-[56px] min-w-[56px] bg-neutral-800 border border-neutral-700 py-1 px-1 text-center report-sticky-shadow">
                            Year
                          </th>
                          <th className="border border-neutral-700 py-1 px-1 text-center">From</th>
                          <th className="border border-neutral-700 py-1 px-1 text-center">To</th>
                          <th className="border border-neutral-700 py-1 px-1 text-center">
                            Due Date
                          </th>
                          <th className="border border-neutral-700 py-1 px-1 text-center">
                            Site Sub Date
                          </th>
                          <th className="border border-neutral-700 py-1 px-1 text-right">
                            Consumption
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-right">
                            Amount
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-right">
                            Adv. / Credit
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-right">
                            Adv. Bal.
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-left">
                            RFP No &amp; Date
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-left">
                            Pay Type / E-Banking
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-left">
                            CV No
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-left">
                            CV Date / Rcvd
                          </th>
                          <th className="border border-neutral-700 py-1 px-1 text-center">
                            Payment Date
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-left">
                            OR / Receipt
                          </th>
                          <th className="border border-neutral-700 py-1 px-1.5 text-center">
                            Status
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {displayRows.length === 0 ? (
                          <tr>
                            <td
                              colSpan={17}
                              className="border border-neutral-200 py-6 text-center text-xs text-neutral-500"
                            >
                              No billing history recorded for this account in the selected period.
                            </td>
                          </tr>
                        ) : (
                          displayRows.map((row, rowIdx) => {
                            const e = row.entry;
                            const payMeta = e
                              ? formatPayTypeDetail(e)
                              : { primary: '', secondary: '' };
                            const isCancelled = Boolean(e?.isCancelled);
                            const isAltRow = rowIdx % 2 === 1;
                            const rowBgClass = isCancelled
                              ? 'bg-red-50/40 text-neutral-500'
                              : isAltRow
                              ? `report-row-alt bg-neutral-50 ${e ? 'text-neutral-950' : 'text-neutral-400'}`
                              : `bg-white ${e ? 'text-neutral-950' : 'text-neutral-400'}`;
                            const stickyBgClass = isCancelled
                              ? 'bg-red-50'
                              : isAltRow
                              ? 'report-row-alt bg-neutral-50'
                              : 'bg-white';
                            const statusText = e ? normalizeLedgerStatusLabel(e.status) : '';
                            const statusColor = isCancelled
                              ? 'text-red-700'
                              : statusText.includes('PAID') || statusText === 'ADV. SETTLED'
                              ? 'text-emerald-700'
                              : statusText.includes('CHEQUE') || statusText === 'CREDIT BAL.'
                              ? 'text-blue-700'
                              : statusText.includes('REQUESTED')
                              ? 'text-amber-700'
                              : statusText === 'ZERO BILL'
                              ? 'text-neutral-500'
                              : 'text-neutral-700';

                            return (
                              <tr
                                key={row.rowKey}
                                className={`border-b border-neutral-300 align-top ${rowBgClass}`}
                              >
                                {/* Month (+ optional subtle bill link on screen) */}
                                <td
                                  className={`sticky left-0 z-10 w-[96px] min-w-[96px] py-1.5 px-1.5 text-left font-medium text-neutral-900 whitespace-nowrap ${stickyBgClass}`}
                                >
                                  <div className="inline-flex items-center gap-1">
                                    <span>{row.monthLabel}</span>
                                    {e?.transactionType &&
                                      e.transactionType.toLowerCase() !== 'bills' && (
                                        <span className="text-[9.5px] font-normal text-neutral-500">
                                          ({e.transactionType})
                                        </span>
                                      )}
                                    {sanitizeExternalUrl(e?.link) && (
                                      <a
                                        href={sanitizeExternalUrl(e?.link)}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        title="Open scanned SOA bill"
                                        className="rfp-print-hide text-blue-700 hover:text-blue-900"
                                      >
                                        <ExternalLink className="h-3 w-3" />
                                      </a>
                                    )}
                                  </div>
                                </td>

                                {/* Year */}
                                <td
                                  className={`sticky left-[96px] z-10 w-[56px] min-w-[56px] py-1.5 px-1 text-center tabular-nums text-neutral-800 whitespace-nowrap report-sticky-shadow ${stickyBgClass}`}
                                >
                                  {row.yearLabel}
                                </td>

                                {/* From */}
                                <td className="py-1.5 px-1 text-center tabular-nums whitespace-nowrap">
                                  {e ? formatLedgerDate(e.cycleFrom) : ''}
                                </td>

                                {/* To */}
                                <td className="py-1.5 px-1 text-center tabular-nums whitespace-nowrap">
                                  {e ? formatLedgerDate(e.cycleTo) : ''}
                                </td>

                                {/* Due Date */}
                                <td className="py-1.5 px-1 text-center tabular-nums whitespace-nowrap">
                                  {e ? formatLedgerDate(e.dueDate) : ''}
                                </td>

                                {/* Site Sub Date */}
                                <td className="py-1.5 px-1 text-center tabular-nums whitespace-nowrap">
                                  {e ? formatLedgerDate(e.siteSubDate) : ''}
                                </td>

                                {/* Consumption */}
                                <td className="py-1.5 px-1 text-right tabular-nums whitespace-nowrap">
                                  {e && e.consumption && e.consumption !== '—'
                                    ? e.consumption
                                    : ''}
                                </td>

                                {/* Amount */}
                                <td
                                  className={`py-1.5 px-1.5 text-right tabular-nums whitespace-nowrap font-medium ${
                                    isCancelled
                                      ? 'line-through'
                                      : e?.billingTreatment === 'overpayment_credit'
                                      ? 'text-blue-700'
                                      : ''
                                  }`}
                                >
                                  {e && e.amount ? formatPeso(e.amount, true) : ''}
                                </td>

                                {/* Advance / Credit Activity */}
                                <td className="py-1.5 px-1.5 text-right tabular-nums whitespace-nowrap">
                                  {e && !isCancelled ? (
                                    e.billingTreatment === 'advance_deposit' &&
                                    (e.advanceDeposit ?? 0) > 0 ? (
                                      <span className="font-semibold text-emerald-700">
                                        +{formatPeso(e.advanceDeposit ?? 0, true)}
                                      </span>
                                    ) : (e.advanceApplied ?? 0) > 0 ? (
                                      <span className="font-medium text-blue-700">
                                        -{formatPeso(e.advanceApplied ?? 0, true)}
                                      </span>
                                    ) : e.billingTreatment === 'overpayment_credit' &&
                                      (e.creditRemaining ?? 0) > 0 ? (
                                      <span className="font-medium text-blue-700">
                                        Cr. {formatPeso(e.creditRemaining ?? 0, true)}
                                      </span>
                                    ) : e.billingTreatment === 'zero_bill' ? (
                                      <span className="text-[9.5px] text-neutral-500">Zero</span>
                                    ) : (
                                      ''
                                    )
                                  ) : (
                                    ''
                                  )}
                                </td>

                                {/* Running Advance / Credit Balance */}
                                <td className="py-1.5 px-1.5 text-right tabular-nums whitespace-nowrap font-mono">
                                  {e && !isCancelled &&
                                  ((e.runningAdvanceBalance ?? 0) > 0 ||
                                    (e.advanceDeposit ?? 0) > 0 ||
                                    (e.advanceApplied ?? 0) > 0) ? (
                                    <span
                                      className={
                                        (e.runningAdvanceBalance ?? 0) > 0
                                          ? 'font-semibold text-blue-800'
                                          : 'text-neutral-500'
                                      }
                                    >
                                      {formatPeso(e.runningAdvanceBalance ?? 0, true)}
                                    </span>
                                  ) : (
                                    ''
                                  )}
                                </td>

                                {/* RFP No & Date */}
                                <td className="py-1.5 px-1.5 text-left whitespace-nowrap">
                                  {e && e.rfpNo && e.rfpNo !== '—' ? (
                                    <div>
                                      <div className="font-mono font-semibold text-neutral-900">
                                        {e.rfpNo}
                                      </div>
                                      {e.rfpDate && (
                                        <div className="text-[9.5px] text-neutral-600 tabular-nums">
                                          {formatLedgerDate(e.rfpDate)}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    ''
                                  )}
                                </td>

                                {/* Pay Type / E-Banking */}
                                <td className="py-1.5 px-1.5 text-left min-w-[110px]">
                                  {payMeta.primary ? (
                                    <div>
                                      <div className="font-medium text-neutral-900 whitespace-nowrap">
                                        {payMeta.primary}
                                      </div>
                                      {payMeta.secondary && (
                                        <div className="text-[9.5px] text-neutral-600 leading-tight">
                                          {payMeta.secondary}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    ''
                                  )}
                                </td>

                                {/* CV No */}
                                <td className="py-1.5 px-1.5 text-left font-mono font-medium whitespace-nowrap">
                                  {e && e.cvNo && e.cvNo !== '—' ? e.cvNo : ''}
                                </td>

                                {/* CV Date / Received */}
                                <td className="py-1.5 px-1.5 text-left whitespace-nowrap tabular-nums">
                                  {e && (e.cvDate || e.cvReceivedDate) ? (
                                    <div>
                                      {e.cvDate && (
                                        <div className="text-neutral-900">
                                          CV: {formatLedgerDate(e.cvDate)}
                                        </div>
                                      )}
                                      {e.cvReceivedDate && (
                                        <div className="text-[9.5px] text-neutral-600">
                                          Rcvd: {formatLedgerDate(e.cvReceivedDate)}
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    ''
                                  )}
                                </td>

                                {/* Payment Date */}
                                <td className="py-1.5 px-1 text-center tabular-nums whitespace-nowrap">
                                  {e ? formatLedgerDate(e.paymentDate) : ''}
                                </td>

                                {/* OR / Receipt Details */}
                                <td className="py-1.5 px-1.5 text-left min-w-[120px]">
                                  {e?.orReceipts && e.orReceipts.length > 0 ? (
                                    <div className="space-y-0.5">
                                      {e.orReceipts.map((orRec, idx) => (
                                        <div
                                          key={`${orRec.rowIndex}-${idx}`}
                                          className="text-[9.5px] leading-tight text-neutral-800"
                                        >
                                          <span className="font-medium">
                                            {[orRec.receiptType, orRec.receiptNo ? `#${orRec.receiptNo}` : '']
                                              .filter(Boolean)
                                              .join(' ') || 'OR'}
                                          </span>
                                          {orRec.receiptDate && (
                                            <span className="text-neutral-600 tabular-nums">
                                              {' '}
                                              · {formatLedgerDate(orRec.receiptDate)}
                                            </span>
                                          )}
                                          {orRec.amount && (
                                            <span className="text-neutral-700 tabular-nums">
                                              {' '}
                                              ({formatPeso(orRec.amount, true)})
                                            </span>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  ) : e?.orSummary ? (
                                    <span className="text-[9.5px] text-neutral-800">
                                      {e.orSummary}
                                    </span>
                                  ) : e?.onlinePaymentStatus ? (
                                    <span className="text-[9.5px] text-neutral-600">
                                      Online: {e.onlinePaymentStatus}
                                    </span>
                                  ) : (
                                    ''
                                  )}
                                </td>

                                {/* Status */}
                                <td
                                  className={`py-1.5 px-1.5 text-center font-semibold uppercase whitespace-nowrap ${statusColor}`}
                                >
                                  {statusText}
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>

                  {/* SEPARATED NON-BILL SOA ENTRIES (FEES, SURCHARGES, PENALTIES & OTHER CHARGES) */}
                  {nonBillScopedRows.length > 0 && (
                    <div className="border border-neutral-300 bg-white">
                      <div className="bg-neutral-100 border-b border-neutral-300 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <h3 className="text-[11px] font-bold uppercase tracking-wide text-neutral-900">
                            Non-Bill SOA Entries (Fees, Surcharges &amp; Other Charges)
                          </h3>
                          <span className="border border-neutral-400 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-neutral-700 tabular-nums">
                            {nonBillScopedRows.length}{' '}
                            {nonBillScopedRows.length === 1 ? 'entry' : 'entries'}
                          </span>
                        </div>
                        <span className="text-[11px] font-bold text-neutral-900 tabular-nums font-mono">
                          Subtotal: {formatPeso(ledgerTotals.totalNonBillAmount, true)}
                        </span>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-[10.5px]">
                          <thead>
                            <tr className="bg-neutral-700 text-white font-semibold">
                              <th className="border border-neutral-600 py-1 px-1.5 text-left">
                                Month
                              </th>
                              <th className="border border-neutral-600 py-1 px-1 text-center">
                                Year
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-left">
                                Type
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-left">
                                SOA ID
                              </th>
                              <th className="border border-neutral-600 py-1 px-1 text-center">
                                Due Date
                              </th>
                              <th className="border border-neutral-600 py-1 px-1 text-center">
                                Site Sub Date
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-right">
                                Amount
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-left">
                                RFP No &amp; Date
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-left">
                                Pay Type / E-Banking
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-left">
                                CV No
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-left">
                                CV Date / Rcvd
                              </th>
                              <th className="border border-neutral-600 py-1 px-1 text-center">
                                Payment Date
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-left">
                                OR / Receipt
                              </th>
                              <th className="border border-neutral-600 py-1 px-1.5 text-center">
                                Status
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {nonBillScopedRows.map((e, rowIdx) => {
                              const payMeta = formatPayTypeDetail(e);
                              const isCancelled = Boolean(e.isCancelled);
                              const isAltRow = rowIdx % 2 === 1;
                              const rowBgClass = isCancelled
                                ? 'bg-red-50/40 text-neutral-500'
                                : isAltRow
                                ? 'report-row-alt bg-neutral-50 text-neutral-950'
                                : 'bg-white text-neutral-950';
                              const statusText = normalizeLedgerStatusLabel(e.status);
                              const statusColor = isCancelled
                                ? 'text-red-700'
                                : statusText.includes('PAID') || statusText === 'ADV. SETTLED'
                                ? 'text-emerald-700'
                                : statusText.includes('CHEQUE') || statusText === 'CREDIT BAL.'
                                ? 'text-blue-700'
                                : statusText.includes('REQUESTED')
                                ? 'text-amber-700'
                                : statusText === 'ZERO BILL'
                                ? 'text-neutral-500'
                                : 'text-neutral-700';

                              return (
                                <tr
                                  key={`nonbill-${e.id}-${rowIdx}`}
                                  className={`border-b border-neutral-300 align-top ${rowBgClass}`}
                                >
                                  <td className="py-1.5 px-1.5 text-left font-medium text-neutral-900 whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1">
                                      <span>{e.month || '—'}</span>
                                      {sanitizeExternalUrl(e.link) && (
                                        <a
                                          href={sanitizeExternalUrl(e.link)}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          title="Open scanned non-bill SOA"
                                          className="rfp-print-hide text-blue-700 hover:text-blue-900"
                                        >
                                          <ExternalLink className="h-3 w-3" />
                                        </a>
                                      )}
                                    </div>
                                  </td>
                                  <td className="py-1.5 px-1 text-center tabular-nums text-neutral-800 whitespace-nowrap">
                                    {e.year || '—'}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-left font-semibold text-neutral-900 whitespace-nowrap">
                                    {e.transactionType || 'Fee'}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-left font-mono text-neutral-700 whitespace-nowrap">
                                    {e.soaId || '—'}
                                  </td>
                                  <td className="py-1.5 px-1 text-center tabular-nums whitespace-nowrap">
                                    {formatLedgerDate(e.dueDate)}
                                  </td>
                                  <td className="py-1.5 px-1 text-center tabular-nums whitespace-nowrap">
                                    {formatLedgerDate(e.siteSubDate)}
                                  </td>
                                  <td
                                    className={`py-1.5 px-1.5 text-right tabular-nums whitespace-nowrap font-medium ${
                                      isCancelled ? 'line-through' : ''
                                    }`}
                                  >
                                    {e.amount ? formatPeso(e.amount, true) : ''}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-left whitespace-nowrap">
                                    {e.rfpNo && e.rfpNo !== '—' ? (
                                      <div>
                                        <div className="font-mono font-semibold text-neutral-900">
                                          {e.rfpNo}
                                        </div>
                                        {e.rfpDate && (
                                          <div className="text-[9.5px] text-neutral-600 tabular-nums">
                                            {formatLedgerDate(e.rfpDate)}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      ''
                                    )}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-left min-w-[110px]">
                                    {payMeta.primary ? (
                                      <div>
                                        <div className="font-medium text-neutral-900 whitespace-nowrap">
                                          {payMeta.primary}
                                        </div>
                                        {payMeta.secondary && (
                                          <div className="text-[9.5px] text-neutral-600 leading-tight">
                                            {payMeta.secondary}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      ''
                                    )}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-left font-mono font-medium whitespace-nowrap">
                                    {e.cvNo && e.cvNo !== '—' ? e.cvNo : ''}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-left whitespace-nowrap tabular-nums">
                                    {e.cvDate || e.cvReceivedDate ? (
                                      <div>
                                        {e.cvDate && (
                                          <div className="text-neutral-900">
                                            CV: {formatLedgerDate(e.cvDate)}
                                          </div>
                                        )}
                                        {e.cvReceivedDate && (
                                          <div className="text-[9.5px] text-neutral-600">
                                            Rcvd: {formatLedgerDate(e.cvReceivedDate)}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      ''
                                    )}
                                  </td>
                                  <td className="py-1.5 px-1 text-center tabular-nums whitespace-nowrap">
                                    {formatLedgerDate(e.paymentDate)}
                                  </td>
                                  <td className="py-1.5 px-1.5 text-left min-w-[120px]">
                                    {e.orReceipts && e.orReceipts.length > 0 ? (
                                      <div className="space-y-0.5">
                                        {e.orReceipts.map((orRec, idx) => (
                                          <div
                                            key={`${orRec.rowIndex}-${idx}`}
                                            className="text-[9.5px] leading-tight text-neutral-800"
                                          >
                                            <span className="font-medium">
                                              {[
                                                orRec.receiptType,
                                                orRec.receiptNo ? `#${orRec.receiptNo}` : '',
                                              ]
                                                .filter(Boolean)
                                                .join(' ') || 'OR'}
                                            </span>
                                            {orRec.receiptDate && (
                                              <span className="text-neutral-600 tabular-nums">
                                                {' '}
                                                · {formatLedgerDate(orRec.receiptDate)}
                                              </span>
                                            )}
                                            {orRec.amount && (
                                              <span className="text-neutral-700 tabular-nums">
                                                {' '}
                                                ({formatPeso(orRec.amount, true)})
                                              </span>
                                            )}
                                          </div>
                                        ))}
                                      </div>
                                    ) : e.orSummary ? (
                                      <span className="text-[9.5px] text-neutral-800">
                                        {e.orSummary}
                                      </span>
                                    ) : e.onlinePaymentStatus ? (
                                      <span className="text-[9.5px] text-neutral-600">
                                        Online: {e.onlinePaymentStatus}
                                      </span>
                                    ) : (
                                      ''
                                    )}
                                  </td>
                                  <td
                                    className={`py-1.5 px-1.5 text-center font-semibold uppercase whitespace-nowrap ${statusColor}`}
                                  >
                                    {statusText}
                                  </td>
                                </tr>
                              );
                            })}
                            <tr className="bg-neutral-100 font-bold text-neutral-900">
                              <td colSpan={6} className="py-1.5 px-2 text-right uppercase">
                                Non-Bill SOA Subtotal
                              </td>
                              <td className="py-1.5 px-1.5 text-right tabular-nums font-mono whitespace-nowrap">
                                {formatPeso(ledgerTotals.totalNonBillAmount, true)}
                              </td>
                              <td colSpan={7} />
                            </tr>
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* EXACT RFP ATTACHMENT LEDGER FOOTER TOTALS BAR */}
                  <div className="bg-neutral-800 text-white px-3 py-1.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] font-bold">
                    <div className="flex items-center gap-2">
                      <span>Total Requested</span>
                      <span className="tabular-nums font-mono">
                        {formatPeso(ledgerTotals.totalRequested, true)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span>Total Paid</span>
                      <span className="tabular-nums font-mono">
                        {formatPeso(ledgerTotals.totalPaid, true)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span>
                        {nonBillScopedRows.length > 0 ? 'Total Bills' : 'Total Bill Amount'}
                      </span>
                      <span className="tabular-nums font-mono">
                        {formatPeso(ledgerTotals.totalBillAmount, true)}
                      </span>
                    </div>
                    {nonBillScopedRows.length > 0 && (
                      <>
                        <div className="flex items-center gap-2">
                          <span>Non-Bill SOAs</span>
                          <span className="tabular-nums font-mono text-amber-200">
                            {formatPeso(ledgerTotals.totalNonBillAmount, true)}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span>Grand Total</span>
                          <span className="tabular-nums font-mono">
                            {formatPeso(ledgerTotals.totalCombinedAmount, true)}
                          </span>
                        </div>
                      </>
                    )}
                    <div className="flex items-center gap-2">
                      <span>Total Advances</span>
                      <span className="tabular-nums font-mono text-emerald-300">
                        {formatPeso(ledgerTotals.totalAdvanceDeposited, true)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span>Adv. Applied</span>
                      <span className="tabular-nums font-mono text-sky-300">
                        {formatPeso(ledgerTotals.totalAdvanceApplied, true)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span>Remaining Credit</span>
                      <span className="tabular-nums font-mono text-amber-300">
                        {formatPeso(ledgerTotals.currentAdvanceBalance, true)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span>Total Consumption</span>
                      <span className="tabular-nums font-mono">
                        {ledgerTotals.totalConsumption.toLocaleString('en-PH', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </span>
                    </div>
                  </div>

                  {/* BOTTOM ATTACHMENT QR STRIP (HALF-LETTER FRIENDLY) */}
                  {includeAttachmentQr && (
                    <LedgerAttachmentQrStrip
                      items={scopedLedgerRows
                        .filter((r) => Boolean(r.link))
                        .map<LedgerQrItem>((r, idx) => {
                          const mShort = (r.month || 'SOA').slice(0, 3).toUpperCase();
                          const yrShort =
                            selectedYear === 'ALL' && r.year ? ` '${r.year.slice(-2)}` : '';
                          return {
                            key: `rep-qr-${r.id || idx}-${idx}`,
                            label: `${mShort}${yrShort}`,
                            sublabel: isNonBillConnectedSoaType(r.transactionType)
                              ? (r.transactionType || 'Fee').slice(0, 6)
                              : undefined,
                            rawUrl: r.link,
                          };
                        })}
                    />
                  )}

                  {/* ACTUAL DISBURSEMENT, CV & OFFICIAL RECEIPT TRAIL */}
                  {disbursementTrailRows.length > 0 && (
                    <div className="pt-2 border-t border-neutral-200 space-y-2">
                      <div className="flex items-baseline justify-between">
                        <h3 className="text-xs font-bold text-neutral-900">
                          Actual RFP, CV &amp; Payment Breakdown
                        </h3>
                        <span className="text-[10.5px] text-neutral-600 tabular-nums">
                          {disbursementTrailRows.length} disbursement record
                          {disbursementTrailRows.length === 1 ? '' : 's'}
                        </span>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse border border-neutral-300 text-[10px]">
                          <thead>
                            <tr className="bg-neutral-100 text-neutral-900 font-semibold">
                              <th className="border border-neutral-300 px-2 py-1 text-left">
                                Billing Period
                              </th>
                              <th className="border border-neutral-300 px-2 py-1 text-left">
                                SOA ID
                              </th>
                              <th className="border border-neutral-300 px-2 py-1 text-left">
                                RFP Details
                              </th>
                              <th className="border border-neutral-300 px-2 py-1 text-left">
                                CV Details
                              </th>
                              <th className="border border-neutral-300 px-2 py-1 text-left">
                                Payment &amp; OR Details
                              </th>
                              <th className="border border-neutral-300 px-2 py-1 text-right">
                                Amount
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {disbursementTrailRows.map((e) => {
                              const payMeta = formatPayTypeDetail(e);
                              return (
                                <tr
                                  key={`trail-${e.id}`}
                                  className={`border-b border-neutral-200 align-top ${
                                    e.isCancelled ? 'bg-red-50/40 text-neutral-500' : 'bg-white'
                                  }`}
                                >
                                  <td className="border border-neutral-300 px-2 py-1.5 font-medium text-neutral-900 whitespace-nowrap">
                                    {e.periodLabel}
                                    {e.transactionType && e.transactionType !== 'Bills' && (
                                      <div className="text-[9.5px] font-normal text-neutral-600">
                                        {e.transactionType}
                                      </div>
                                    )}
                                  </td>
                                  <td className="border border-neutral-300 px-2 py-1.5 font-mono text-neutral-700 whitespace-nowrap">
                                    {e.soaId || '—'}
                                  </td>
                                  <td className="border border-neutral-300 px-2 py-1.5">
                                    {e.rfpNo && e.rfpNo !== '—' ? (
                                      <div className="space-y-0.5">
                                        <div className="font-mono font-semibold text-neutral-950">
                                          {e.rfpNo}
                                          {e.rfpDate && (
                                            <span className="font-sans font-normal text-neutral-600">
                                              {' '}
                                              · {formatLedgerDate(e.rfpDate)}
                                            </span>
                                          )}
                                        </div>
                                        <div className="text-neutral-700">
                                          {[payMeta.primary, payMeta.secondary]
                                            .filter(Boolean)
                                            .join(' — ') || '—'}
                                        </div>
                                        {e.isCancelled && e.cancelReason && (
                                          <div className="text-red-700 font-medium">
                                            Cancelled: {e.cancelReason}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="text-neutral-500">No RFP yet</span>
                                    )}
                                  </td>
                                  <td className="border border-neutral-300 px-2 py-1.5 whitespace-nowrap tabular-nums">
                                    {e.cvNo && e.cvNo !== '—' ? (
                                      <div className="space-y-0.5">
                                        <div className="font-mono font-semibold text-neutral-950">
                                          {e.cvNo}
                                        </div>
                                        {e.cvDate && (
                                          <div className="text-neutral-700">
                                            CV Date: {formatLedgerDate(e.cvDate)}
                                          </div>
                                        )}
                                        {e.cvReceivedDate && (
                                          <div className="text-neutral-700">
                                            Received: {formatLedgerDate(e.cvReceivedDate)}
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <span className="text-neutral-500">Pending CV</span>
                                    )}
                                  </td>
                                  <td className="border border-neutral-300 px-2 py-1.5">
                                    <div className="space-y-0.5">
                                      {e.paymentDate && (
                                        <div className="font-medium text-neutral-900 tabular-nums">
                                          Paid: {formatLedgerDate(e.paymentDate)}
                                        </div>
                                      )}
                                      {e.orReceipts && e.orReceipts.length > 0 ? (
                                        e.orReceipts.map((o, idx) => (
                                          <div
                                            key={`${o.rowIndex}-${idx}`}
                                            className="text-neutral-700 tabular-nums"
                                          >
                                            {[
                                              o.receiptType || 'Receipt',
                                              o.receiptNo ? `#${o.receiptNo}` : '',
                                              o.receiptDate
                                                ? formatLedgerDate(o.receiptDate)
                                                : '',
                                              o.amount ? formatPeso(o.amount, true) : '',
                                            ]
                                              .filter(Boolean)
                                              .join(' · ')}
                                          </div>
                                        ))
                                      ) : e.orSummary ? (
                                        <div className="text-neutral-700 tabular-nums">
                                          {e.orSummary}
                                        </div>
                                      ) : e.onlinePaymentStatus ? (
                                        <div className="text-neutral-700">
                                          Online Payment: {e.onlinePaymentStatus}
                                          {e.onlinePaymentDateAdded
                                            ? ` (${formatLedgerDate(e.onlinePaymentDateAdded)})`
                                            : ''}
                                        </div>
                                      ) : !e.paymentDate ? (
                                        <span className="text-neutral-500">Unpaid / Pending</span>
                                      ) : null}
                                    </div>
                                  </td>
                                  <td className="border border-neutral-300 px-2 py-1.5 text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                                    {e.amount ? formatPeso(e.amount, true) : '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Quiet Printable Footer Line */}
                  <div className="pt-1 flex items-center justify-between text-[9.5px] text-neutral-500 border-t border-neutral-200">
                    <span>
                      Utility Bills Processing Portal · Account Historical Ledger Report
                    </span>
                    <span className="tabular-nums">
                      Generated by {currentUser.fullName} ·{' '}
                      {new Date().toLocaleDateString('en-PH', {
                        year: 'numeric',
                        month: 'short',
                        day: 'numeric',
                      })}
                    </span>
                  </div>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
      )}
    </main>
  );
}
