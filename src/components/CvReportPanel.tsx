import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  CalendarRange,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  Filter,
  Loader2,
  Play,
  Search,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  CvOrRecord,
  MasterAccountRecord,
  MigratedBillRecord,
  SOA_MONTH_OPTIONS,
} from '../types/billing';
import { ArchiveManifestEntry, ArchivedBillRecord } from '../types/archive';
import {
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseMoneyNumber,
} from '../services/billingService';
import {
  fetchArchiveManifest,
  fetchArchiveYearsOnDemand,
  mergeMigratedWithArchiveRecords,
} from '../services/archiveService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { formatDisplayDate } from '../utils/billingUi';

interface CvReportPanelProps {
  snapshot: BillingWorkspaceSnapshot | null;
  dbConfig: DatabaseConfig;
  isLoading: boolean;
}

interface PeriodSpec {
  year: number;
  monthIndex: number; // 0..11
  monthName: string; // e.g. 'July'
  periodKey: string; // e.g. 'July_2025'
}

interface PeriodCellData {
  periodAccountKey: string; // e.g. 'July_2025_457117000101'
  rfpAmount: number | null;
  rfpNos: string[];
  cvNos: string[];
  cvDates: string[];
}

interface CvReportRow {
  accntId: string;
  accountNo: string;
  accountNoAlt: string;
  developerCode: string;
  companyName: string;
  utilityType: string;
  projectCode: string;
  serviceRate: string;
  smeType: string;
  accountStatus: string;
  activeDate: string;
  inactiveDate: string;
  isStreetlight: boolean;
  periods: Record<string, PeriodCellData>;
}

const DEVELOPER_DISPLAY_MAP: Record<string, string> = {
  TNADC: 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORP': 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORP.': 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORPORATION': 'The New Apec Development Corporation',
  CDC: 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORP': 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORP.': 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORPORATION': 'Cumberland Development Corporation',
  ALC: 'Amanaland Corporation',
  'AMANALAND CORP': 'Amanaland Corporation',
  'AMANALAND CORP.': 'Amanaland Corporation',
  'AMANALAND CORPORATION': 'Amanaland Corporation',
};

function resolveCompanyName(rawDev: string): string {
  const trimmed = (rawDev || '').trim();
  if (!trimmed) return '';
  return DEVELOPER_DISPLAY_MAP[trimmed.toUpperCase()] || trimmed;
}

function formatPeso(amount: number | null): string {
  if (amount === null || !Number.isFinite(amount)) return '';
  const safe = Object.is(amount, -0) || Math.abs(amount) < 0.0005 ? 0 : amount;
  const formatted = Math.abs(safe).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return safe < 0 ? `-₱${formatted}` : `₱${formatted}`;
}

function parseSortableDateMs(raw: string): number {
  const trimmed = (raw || '').trim();
  if (!trimmed) return Number.NaN;
  const parsed = Date.parse(trimmed);
  if (Number.isFinite(parsed)) return parsed;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso) {
    return Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
  }
  return Number.NaN;
}

function extractActiveAndInactiveDates(acct: MasterAccountRecord): {
  activeDate: string;
  inactiveDate: string;
} {
  const statusEntries = [...(acct.statusHistory || [])].filter((s) => (s.date || '').trim());
  statusEntries.sort((a, b) => {
    const msA = parseSortableDateMs(a.date);
    const msB = parseSortableDateMs(b.date);
    if (Number.isFinite(msA) && Number.isFinite(msB)) return msA - msB;
    return a.rowIndex - b.rowIndex;
  });

  let activeDate = '';
  let inactiveDate = '';

  for (const entry of statusEntries) {
    const st = (entry.status || '').trim().toUpperCase();
    if (!activeDate && st === 'ACTIVE') {
      activeDate = entry.date.trim();
    }
    if (
      st.includes('INACTIVE') ||
      st.includes('TERMINAT') ||
      st.includes('DISCONNECT') ||
      st.includes('CLOSED')
    ) {
      inactiveDate = entry.date.trim();
    }
  }

  // Fallback for Active Date: earliest snapshot date
  if (!activeDate && acct.snapshots && acct.snapshots.length > 0) {
    const snaps = [...acct.snapshots].filter((s) => (s.date || '').trim());
    snaps.sort((a, b) => {
      const msA = parseSortableDateMs(a.date);
      const msB = parseSortableDateMs(b.date);
      if (Number.isFinite(msA) && Number.isFinite(msB)) return msA - msB;
      return a.rowIndex - b.rowIndex;
    });
    if (snaps.length > 0) {
      activeDate = snaps[0].date.trim();
    }
  }

  return {
    activeDate: activeDate ? formatDisplayDate(activeDate) : '',
    inactiveDate: inactiveDate ? formatDisplayDate(inactiveDate) : '',
  };
}

function isStreetlightText(raw: string | undefined): boolean {
  const hay = (raw || '').toLowerCase();
  return hay.includes('streetlight') || hay.includes('street light');
}

function isStreetlightAccount(acct: MasterAccountRecord): boolean {
  return isStreetlightText(
    `${acct.modifier || ''} ${acct.smeType || ''} ${acct.group || ''} ${acct.currentUsedFor || ''}`
  );
}

function csvEscape(value: string): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildPeriodsList(
  fromYear: number,
  fromMonthIdx: number,
  toYear: number,
  toMonthIdx: number
): PeriodSpec[] {
  const startTotal = fromYear * 12 + fromMonthIdx;
  const endTotal = toYear * 12 + toMonthIdx;
  if (endTotal < startTotal) return [];
  const list: PeriodSpec[] = [];
  for (let m = startTotal; m <= endTotal; m += 1) {
    const year = Math.floor(m / 12);
    const monthIndex = m % 12;
    const monthName = SOA_MONTH_OPTIONS[monthIndex];
    list.push({
      year,
      monthIndex,
      monthName,
      periodKey: `${monthName}_${year}`,
    });
  }
  return list;
}

export function CvReportPanel({ snapshot, dbConfig, isLoading }: CvReportPanelProps) {
  // Lightly load _Archive_Manifest on mount so historical archive years appear in period selectors
  const [archiveManifestEntries, setArchiveManifestEntries] = useState<ArchiveManifestEntry[]>([]);
  const [loadedArchiveRecords, setLoadedArchiveRecords] = useState<ArchivedBillRecord[]>([]);
  const [loadedArchiveYears, setLoadedArchiveYears] = useState<string[]>([]);
  const [isLoadingArchiveYears, setIsLoadingArchiveYears] = useState(false);

  useEffect(() => {
    let active = true;
    fetchArchiveManifest(dbConfig)
      .then((res) => {
        if (!active) return;
        setArchiveManifestEntries(
          (res.entries || []).filter((e) => e.tabExists && e.rowCount > 0)
        );
      })
      .catch(() => {
        // Silent fallback if Archive bridge is not yet configured
      });
    return () => {
      active = false;
    };
  }, [dbConfig]);

  // Determine available years from snapshot + _Archive_Manifest
  const availableYears = useMemo(() => {
    const set = new Set<number>();
    const currentYear = new Date().getFullYear();
    set.add(currentYear);
    set.add(2026);
    set.add(2025);
    for (const r of snapshot?.rfpAll || []) {
      const y = Number(normalizeYearValue(r.year));
      if (Number.isFinite(y) && y >= 2020 && y <= 2035) set.add(y);
    }
    for (const m of snapshot?.migratedAll || []) {
      const y = Number(normalizeYearValue(m.year));
      if (Number.isFinite(y) && y >= 2020 && y <= 2035) set.add(y);
    }
    for (const e of archiveManifestEntries) {
      const y = Number(e.year);
      if (Number.isFinite(y) && y >= 2020 && y <= 2035) set.add(y);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [snapshot, archiveManifestEntries]);

  const defaultYear = availableYears.includes(2026)
    ? 2026
    : availableYears[availableYears.length - 1] || new Date().getFullYear();

  // Draft range inputs (prompted before generating)
  const [fromYear, setFromYear] = useState<number>(defaultYear);
  const [fromMonthIdx, setFromMonthIdx] = useState<number>(0); // January
  const [toYear, setToYear] = useState<number>(defaultYear);
  const [toMonthIdx, setToMonthIdx] = useState<number>(11); // December
  const [rangeError, setRangeError] = useState<string | null>(null);

  // Committed generated range (null until user clicks Generate CV Report)
  const [generatedRange, setGeneratedRange] = useState<{
    fromYear: number;
    fromMonthIdx: number;
    toYear: number;
    toMonthIdx: number;
  } | null>(null);

  // Post-generation filters (strictly Streetlight accounts only)
  const [serviceRateFilter, setServiceRateFilter] = useState<string>('ALL');
  const [developerFilter, setDeveloperFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activePeriodIdx, setActivePeriodIdx] = useState<number>(-1);

  const mergedHistoricalRecords = useMemo<MigratedBillRecord[]>(() => {
    const base = snapshot?.migratedAll || [];
    if (loadedArchiveRecords.length === 0) return base;
    return mergeMigratedWithArchiveRecords(
      base,
      loadedArchiveRecords,
      snapshot?.accountEquivalenceMap
    );
  }, [snapshot?.migratedAll, snapshot?.accountEquivalenceMap, loadedArchiveRecords]);

  // Intelligently detect ALL Streetlight accounts from LUT_Accnts + RFP_Request + Migrated/Archive
  const streetlightAccounts = useMemo<MasterAccountRecord[]>(() => {
    if (!snapshot) return [];
    const streetlightAcctKeys = new Set<string>();
    for (const r of snapshot.rfpAll || []) {
      if (isStreetlightText(r.rfpCategory) || isStreetlightText(r.transactionType)) {
        const k = normalizeAccountKey(r.accountNo);
        if (k) streetlightAcctKeys.add(k);
      }
    }
    for (const m of mergedHistoricalRecords) {
      if (isStreetlightText(m.type)) {
        const k = normalizeAccountKey(m.accountNo);
        if (k) streetlightAcctKeys.add(k);
      }
    }

    return (snapshot.masterAccounts || []).filter((acct) => {
      if (isStreetlightAccount(acct)) return true;
      const keys = [
        acct.currentAccountNo,
        acct.currentAccountNoAlt,
        ...(acct.linkedAccountNos || []),
      ];
      return keys.some((raw) => {
        const k = normalizeAccountKey(raw || '');
        return Boolean(k && streetlightAcctKeys.has(k));
      });
    });
  }, [snapshot, mergedHistoricalRecords]);

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const periodHeaderRefs = useRef<Record<string, HTMLTableCellElement | null>>({});

  const snapToMaster = () => {
    setActivePeriodIdx(-1);
    scrollContainerRef.current?.scrollTo({ left: 0, behavior: 'smooth' });
  };

  const snapToPeriod = (idx: number) => {
    if (idx < 0 || idx >= periods.length) return;
    const period = periods[idx];
    const th = periodHeaderRefs.current[period.periodKey];
    const container = scrollContainerRef.current;
    if (th && container) {
      // Offset by 260px (110px Account ID + 150px Account Number pinned columns)
      const targetLeft = Math.max(0, th.offsetLeft - 260);
      container.scrollTo({ left: targetLeft, behavior: 'smooth' });
    }
    setActivePeriodIdx(idx);
  };

  const handleGenerate = async () => {
    const startTotal = fromYear * 12 + fromMonthIdx;
    const endTotal = toYear * 12 + toMonthIdx;
    if (endTotal < startTotal) {
      setRangeError('End period ("To") must be on or after the Start period ("From").');
      return;
    }
    const spanMonths = endTotal - startTotal + 1;
    if (spanMonths > 36) {
      setRangeError('Please select a range of 36 months or fewer per export for optimal speed.');
      return;
    }
    setRangeError(null);
    setGeneratedRange({ fromYear, fromMonthIdx, toYear, toMonthIdx });

    // Auto-load any matching archived years (pre-2026 or 2026 archive gaps) on demand
    const archivedYearSet = new Set(archiveManifestEntries.map((e) => e.year));
    const neededArchiveYears: string[] = [];
    for (let y = fromYear; y <= toYear; y += 1) {
      const yStr = String(y);
      if (archivedYearSet.has(yStr)) {
        neededArchiveYears.push(yStr);
      }
    }
    if (neededArchiveYears.length > 0) {
      setIsLoadingArchiveYears(true);
      try {
        const res = await fetchArchiveYearsOnDemand(dbConfig, neededArchiveYears);
        setLoadedArchiveRecords(res.allRecords);
        setLoadedArchiveYears(neededArchiveYears);
      } catch {
        // Non-blocking fallback to operational snapshot
      } finally {
        setIsLoadingArchiveYears(false);
      }
    } else {
      setLoadedArchiveRecords([]);
      setLoadedArchiveYears([]);
    }
  };

  const periods = useMemo(() => {
    if (!generatedRange) return [];
    return buildPeriodsList(
      generatedRange.fromYear,
      generatedRange.fromMonthIdx,
      generatedRange.toYear,
      generatedRange.toMonthIdx
    );
  }, [generatedRange]);

  // Build CV Report rows across all masterAccounts for the generated period range
  const allRows = useMemo<CvReportRow[]>(() => {
    if (!snapshot || !generatedRange || periods.length === 0) return [];

    const periodKeySet = new Set(periods.map((p) => p.periodKey.toLowerCase()));

    // Map CV_OR by developer|rfpNo for CV fallback when RFP_Request hasn't been stamped yet
    const cvByRfpKey = new Map<string, CvOrRecord[]>();
    for (const cv of snapshot.cvOrAll || []) {
      const rfp = (cv.rfpNo || '').trim().toLowerCase();
      if (!rfp) continue;
      const dev = (cv.developer || '').trim().toLowerCase();
      const k1 = `${dev}|${rfp}`;
      const k2 = `|${rfp}`;
      const list1 = cvByRfpKey.get(k1) || [];
      list1.push(cv);
      cvByRfpKey.set(k1, list1);
      const list2 = cvByRfpKey.get(k2) || [];
      list2.push(cv);
      cvByRfpKey.set(k2, list2);
    }

    // Index every linked account number of Streetlight accounts -> accntId (permanent ID)
    const acctKeyToId = new Map<string, string>();
    for (const acct of streetlightAccounts) {
      const keys = new Set<string>();
      if (acct.currentAccountNo) keys.add(normalizeAccountKey(acct.currentAccountNo));
      if (acct.currentAccountNoAlt) keys.add(normalizeAccountKey(acct.currentAccountNoAlt));
      for (const linked of acct.linkedAccountNos || []) {
        if (linked) keys.add(normalizeAccountKey(linked));
      }
      for (const k of keys) {
        if (k && !acctKeyToId.has(k)) {
          acctKeyToId.set(k, acct.accntId);
        }
      }
    }

    // Accumulator keyed by `${accntId}|${periodKeyLower}`
    interface CellAgg {
      amountSum: number;
      hasAmount: boolean;
      rfpNos: Set<string>;
      cvNos: Set<string>;
      cvDates: Set<string>;
    }
    const cellMap = new Map<string, CellAgg>();

    const addBillingEntry = (
      accountNo: string,
      yearRaw: string,
      monthRaw: string,
      amountRaw: string,
      rfpNoRaw: string,
      cvNoRaw: string,
      cvDateRaw: string,
      developerRaw: string
    ) => {
      const acctKey = normalizeAccountKey(accountNo);
      if (!acctKey) return;
      const accntId = acctKeyToId.get(acctKey);
      if (!accntId) return;

      const year = normalizeYearValue(yearRaw);
      const month = normalizeMonthName(monthRaw);
      if (!year || !month) return;
      const pKeyLower = `${month}_${year}`.toLowerCase();
      if (!periodKeySet.has(pKeyLower)) return;

      const mapKey = `${accntId}|${pKeyLower}`;
      let agg = cellMap.get(mapKey);
      if (!agg) {
        agg = {
          amountSum: 0,
          hasAmount: false,
          rfpNos: new Set<string>(),
          cvNos: new Set<string>(),
          cvDates: new Set<string>(),
        };
        cellMap.set(mapKey, agg);
      }

      const amt = parseMoneyNumber(amountRaw);
      if (amt !== null && Number.isFinite(amt)) {
        agg.amountSum += amt;
        agg.hasAmount = true;
      }

      const cleanRfp = (rfpNoRaw || '').trim();
      if (cleanRfp) agg.rfpNos.add(cleanRfp);

      let cleanCvNo = (cvNoRaw || '').trim();
      let cleanCvDate = (cvDateRaw || '').trim();
      if ((!cleanCvNo || !cleanCvDate) && cleanRfp) {
        const dev = (developerRaw || '').trim().toLowerCase();
        const matches =
          cvByRfpKey.get(`${dev}|${cleanRfp.toLowerCase()}`) ||
          cvByRfpKey.get(`|${cleanRfp.toLowerCase()}`) ||
          [];
        for (const m of matches) {
          if (!cleanCvNo && m.cvNo) cleanCvNo = m.cvNo.trim();
          if (!cleanCvDate && m.cvDate) cleanCvDate = m.cvDate.trim();
        }
      }

      if (cleanCvNo) agg.cvNos.add(cleanCvNo);
      if (cleanCvDate) agg.cvDates.add(formatDisplayDate(cleanCvDate) || cleanCvDate);
    };

    // 1. Live active RFP_Request rows
    for (const r of snapshot.rfpAll || []) {
      if (r.isCancelled) continue;
      addBillingEntry(
        r.accountNo,
        r.year,
        r.month,
        r.rfpAmount,
        r.rfpNo,
        r.cvNumber,
        r.cvDate,
        r.developer
      );
    }

    // 2. Non-promoted, non-cancelled, non-duplicate Migrated_Bills_2026 + on-demand Archive_YYYY rows
    for (const m of mergedHistoricalRecords) {
      if (m.isCancelled || m.isDuplicateSuperseded || m.isPromotedToLive) continue;
      if (!(m.rfpNo || '').trim() && !(m.cvNo || '').trim() && !(m.rfpAmount || m.amount || '').trim()) {
        continue;
      }
      addBillingEntry(
        m.accountNo,
        m.year,
        m.month,
        m.rfpAmount || m.amount,
        m.rfpNo,
        m.cvNo,
        m.cvDate || '',
        m.developer
      );
    }

    // Build rows strictly for Streetlight accounts sorted by Account ID (numeric-aware)
    return [...streetlightAccounts]
      .sort((a, b) => a.accntId.localeCompare(b.accntId, undefined, { numeric: true }))
      .map((acct) => {
        const { activeDate, inactiveDate } = extractActiveAndInactiveDates(acct);
        const serviceRate = (acct.modifier || acct.smeType || acct.group || '').trim();
        const periodsRecord: Record<string, PeriodCellData> = {};

        for (const p of periods) {
          const agg = cellMap.get(`${acct.accntId}|${p.periodKey.toLowerCase()}`);
          periodsRecord[p.periodKey] = {
            periodAccountKey: `${p.periodKey}_${acct.currentAccountNo || acct.accntId}`,
            rfpAmount: agg && agg.hasAmount ? agg.amountSum : null,
            rfpNos: agg ? Array.from(agg.rfpNos) : [],
            cvNos: agg ? Array.from(agg.cvNos) : [],
            cvDates: agg ? Array.from(agg.cvDates) : [],
          };
        }

        return {
          accntId: acct.accntId,
          accountNo: acct.currentAccountNo,
          accountNoAlt: acct.currentAccountNoAlt,
          developerCode: acct.developer,
          companyName: resolveCompanyName(acct.developer),
          utilityType: acct.utilityType || '',
          projectCode: acct.site || '',
          serviceRate,
          smeType: acct.smeType || acct.group || '',
          accountStatus: acct.currentStatus || '',
          activeDate,
          inactiveDate,
          isStreetlight: isStreetlightAccount(acct),
          periods: periodsRecord,
        };
      });
  }, [snapshot, mergedHistoricalRecords, streetlightAccounts, generatedRange, periods]);

  // Filter options derived from generated rows
  const filterOptions = useMemo(() => {
    const serviceRates = new Set<string>();
    const developers = new Set<string>();
    const types = new Set<string>();
    const statuses = new Set<string>();
    for (const r of allRows) {
      if (r.serviceRate) serviceRates.add(r.serviceRate);
      if (r.companyName) developers.add(r.companyName);
      if (r.utilityType) types.add(r.utilityType);
      if (r.accountStatus) statuses.add(r.accountStatus);
    }
    return {
      serviceRates: Array.from(serviceRates).sort((a, b) => a.localeCompare(b)),
      developers: Array.from(developers).sort((a, b) => a.localeCompare(b)),
      types: Array.from(types).sort((a, b) => a.localeCompare(b)),
      statuses: Array.from(statuses).sort((a, b) => a.localeCompare(b)),
    };
  }, [allRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRows.filter((r) => {
      if (serviceRateFilter !== 'ALL' && r.serviceRate !== serviceRateFilter) return false;
      if (developerFilter !== 'ALL' && r.companyName !== developerFilter) return false;
      if (typeFilter !== 'ALL' && r.utilityType !== typeFilter) return false;
      if (statusFilter !== 'ALL' && r.accountStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        r.accntId.toLowerCase().includes(q) ||
        r.accountNo.toLowerCase().includes(q) ||
        r.accountNoAlt.toLowerCase().includes(q) ||
        r.companyName.toLowerCase().includes(q) ||
        r.developerCode.toLowerCase().includes(q) ||
        r.projectCode.toLowerCase().includes(q) ||
        r.serviceRate.toLowerCase().includes(q) ||
        r.accountStatus.toLowerCase().includes(q)
      );
    });
  }, [allRows, serviceRateFilter, developerFilter, typeFilter, statusFilter, searchQuery]);

  // Period column totals (sum of RFP Amount + count of rows with RFP per period)
  const periodSummaries = useMemo(() => {
    const summary: Record<string, { totalAmount: number; withRfpCount: number; withCvCount: number }> = {};
    for (const p of periods) {
      let totalAmount = 0;
      let withRfpCount = 0;
      let withCvCount = 0;
      for (const r of filteredRows) {
        const cell = r.periods[p.periodKey];
        if (!cell) continue;
        if (cell.rfpAmount !== null) totalAmount += cell.rfpAmount;
        if (cell.rfpNos.length > 0) withRfpCount += 1;
        if (cell.cvNos.length > 0) withCvCount += 1;
      }
      summary[p.periodKey] = { totalAmount, withRfpCount, withCvCount };
    }
    return summary;
  }, [periods, filteredRows]);

  const handleExportCsv = () => {
    if (!generatedRange || filteredRows.length === 0 || periods.length === 0) return;

    const headers: string[] = [
      'Account ID',
      'Account Number',
      'Account Number Alt',
      'Company Name',
      'Type',
      'Project Code',
      'Service Rate',
      'Account Status',
      'Active Date',
      'Inactive Date',
    ];

    for (const p of periods) {
      headers.push(p.periodKey, 'RFP Amount', 'RFP No', 'CV No', 'CV Date');
    }

    const lines: string[] = [headers.map(csvEscape).join(',')];

    for (const r of filteredRows) {
      const rowCols: string[] = [
        r.accntId,
        r.accountNo,
        r.accountNoAlt,
        r.companyName,
        r.utilityType,
        r.projectCode,
        r.serviceRate,
        r.accountStatus,
        r.activeDate,
        r.inactiveDate,
      ];

      for (const p of periods) {
        const cell = r.periods[p.periodKey];
        rowCols.push(
          cell?.periodAccountKey || `${p.periodKey}_${r.accountNo}`,
          cell && cell.rfpAmount !== null ? cell.rfpAmount.toFixed(2) : '',
          cell ? cell.rfpNos.join('; ') : '',
          cell ? cell.cvNos.join('; ') : '',
          cell ? cell.cvDates.join('; ') : ''
        );
      }

      lines.push(rowCols.map(csvEscape).join(','));
    }

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const fromTag = `${SOA_MONTH_OPTIONS[generatedRange.fromMonthIdx]}_${generatedRange.fromYear}`;
    const toTag = `${SOA_MONTH_OPTIONS[generatedRange.toMonthIdx]}_${generatedRange.toYear}`;
    a.href = url;
    a.download = `CV_Report_${fromTag}_to_${toTag}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* ==================== RANGE PROMPT & GENERATE BAR ==================== */}
      <div className="rounded-lg border border-slate-200 bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CalendarRange className="h-4 w-4 text-blue-700" />
              <h2 className="text-sm font-semibold text-slate-900">
                CV Report — Streetlights Only
              </h2>
              <span className="rounded-full bg-amber-50 border border-amber-200 px-2 py-0.5 text-[11px] font-semibold text-amber-800 tabular-nums">
                {streetlightAccounts.length} Streetlight accounts detected
              </span>
            </div>
            <p className="text-xs text-slate-500">
              Intelligently scoped to <span className="font-medium text-slate-700">Streetlight accounts only</span>{' '}
              (matched from <span className="font-mono">LUT_Accnts</span> &amp; billing history). Select{' '}
              <span className="font-medium">From</span> to <span className="font-medium">To</span> to generate.
            </p>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            {/* From Month & Year */}
            <div className="flex items-end gap-1.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  From Month
                </label>
                <select
                  value={fromMonthIdx}
                  onChange={(e) => setFromMonthIdx(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  {SOA_MONTH_OPTIONS.map((m, idx) => (
                    <option key={m} value={idx}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  From Year
                </label>
                <select
                  value={fromYear}
                  onChange={(e) => setFromYear(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  {availableYears.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <span className="pb-2 text-xs font-medium text-slate-400">to</span>

            {/* To Month & Year */}
            <div className="flex items-end gap-1.5">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  To Month
                </label>
                <select
                  value={toMonthIdx}
                  onChange={(e) => setToMonthIdx(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  {SOA_MONTH_OPTIONS.map((m, idx) => (
                    <option key={m} value={idx}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  To Year
                </label>
                <select
                  value={toYear}
                  onChange={(e) => setToYear(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs tabular-nums text-slate-900 focus:border-blue-700 focus:outline-none"
                >
                  {availableYears.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleGenerate()}
              disabled={isLoading || isLoadingArchiveYears || !snapshot}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap"
            >
              {isLoadingArchiveYears ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              {isLoadingArchiveYears
                ? 'Loading Archive…'
                : generatedRange
                ? 'Regenerate Report'
                : 'Generate CV Report'}
            </button>

            {generatedRange && (
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={filteredRows.length === 0}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV ({filteredRows.length})
              </button>
            )}
          </div>
        </div>

        {loadedArchiveYears.length > 0 && (
          <div className="mt-3 flex items-center gap-2 border-t border-slate-100 pt-2.5 text-xs text-slate-600">
            <Archive className="h-3.5 w-3.5 text-blue-700 shrink-0" />
            <span>
              Included on-demand historical archive tabs:{' '}
              <span className="font-mono font-medium text-slate-800">
                {loadedArchiveYears.map((y) => `Archive_${y}`).join(', ')}
              </span>{' '}
              (deduplicated against live 2026/2027 records).
            </span>
          </div>
        )}

        {rangeError && (
          <div className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {rangeError}
          </div>
        )}
      </div>

      {/* ==================== EMPTY PROMPT STATE BEFORE GENERATING ==================== */}
      {!generatedRange ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-white px-6 py-14 text-center">
          <FileSpreadsheet className="mx-auto h-10 w-10 text-slate-300" />
          <h3 className="mt-3 text-sm font-semibold text-slate-900">
            Choose a Period Range to Generate the CV Report
          </h3>
          <p className="mx-auto mt-1 max-w-lg text-xs text-slate-500">
            Pick your <span className="font-medium text-slate-700">From Month / Year</span> and{' '}
            <span className="font-medium text-slate-700">To Month / Year</span> above, then click{' '}
            <span className="font-medium text-slate-700">Generate CV Report</span>. Automatically includes{' '}
            <span className="font-medium text-slate-700">Streetlight accounts only</span> ({streetlightAccounts.length}{' '}
            detected) and exports cleanly to Excel/Sheets CSV.
          </p>
        </div>
      ) : (
        <>
          {/* ==================== FILTER & SUMMARY BAR ==================== */}
          <div className="rounded-lg border border-slate-200 bg-white p-3.5 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
                  <Filter className="h-3.5 w-3.5 text-slate-400" />
                  Filters:
                </span>

                {/* Streetlight Service Rate Filter */}
                <select
                  value={serviceRateFilter}
                  onChange={(e) => setServiceRateFilter(e.target.value)}
                  aria-label="Service Rate Filter"
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:border-blue-700 focus:outline-none"
                >
                  <option value="ALL">All Streetlight Rates</option>
                  {filterOptions.serviceRates.map((sr) => (
                    <option key={sr} value={sr}>
                      {sr}
                    </option>
                  ))}
                </select>

                <select
                  value={developerFilter}
                  onChange={(e) => setDeveloperFilter(e.target.value)}
                  aria-label="Company Name Filter"
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                >
                  <option value="ALL">All Companies</option>
                  {filterOptions.developers.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>

                <select
                  value={typeFilter}
                  onChange={(e) => setTypeFilter(e.target.value)}
                  aria-label="Utility Type Filter"
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                >
                  <option value="ALL">All Types</option>
                  {filterOptions.types.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  aria-label="Account Status Filter"
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800 focus:border-blue-700 focus:outline-none"
                >
                  <option value="ALL">All Statuses</option>
                  {filterOptions.statuses.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>

                {/* Search */}
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search ID, account, site..."
                    className="w-52 rounded-md border border-slate-300 bg-white pl-8 pr-7 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none"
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
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 tabular-nums">
                <span>
                  Showing <strong className="text-slate-900">{filteredRows.length}</strong> of{' '}
                  {allRows.length} accounts
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  <strong className="text-slate-900">{periods.length}</strong> month
                  {periods.length === 1 ? '' : 's'} ({periods[0]?.periodKey} →{' '}
                  {periods[periods.length - 1]?.periodKey})
                </span>
              </div>
            </div>
          </div>

          {/* ==================== SNAP-TO-CYCLE NAVIGATION BAR ==================== */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={snapToMaster}
                className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                  activePeriodIdx === -1
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                Master Info
              </button>
              <span className="text-slate-300" aria-hidden="true">|</span>
              {periods.map((p, idx) => {
                const sum = periodSummaries[p.periodKey];
                const isActive = activePeriodIdx === idx;
                return (
                  <button
                    key={p.periodKey}
                    type="button"
                    onClick={() => snapToPeriod(idx)}
                    title={`${p.monthName} ${p.year}: ${sum?.withRfpCount || 0} RFP · ${sum?.withCvCount || 0} CV · ${formatPeso(sum?.totalAmount || 0)}`}
                    className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      isActive
                        ? 'bg-blue-700 text-white shadow-xs'
                        : 'border border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    {p.monthName.slice(0, 3)} {p.year}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {activePeriodIdx >= 0 && periods[activePeriodIdx] && (
                <span className="hidden xl:inline-block rounded bg-white border border-slate-200 px-2 py-1 font-mono text-[11px] text-slate-700 tabular-nums">
                  {periods[activePeriodIdx].monthName} {periods[activePeriodIdx].year}:{' '}
                  <strong>{periodSummaries[periods[activePeriodIdx].periodKey]?.withRfpCount || 0}</strong> RFP ·{' '}
                  <strong>{periodSummaries[periods[activePeriodIdx].periodKey]?.withCvCount || 0}</strong> CV ·{' '}
                  <strong>{formatPeso(periodSummaries[periods[activePeriodIdx].periodKey]?.totalAmount || 0)}</strong>
                </span>
              )}
              <button
                type="button"
                onClick={() =>
                  activePeriodIdx <= 0 ? snapToMaster() : snapToPeriod(activePeriodIdx - 1)
                }
                disabled={activePeriodIdx < 0}
                className="inline-flex items-center gap-0.5 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev Cycle
              </button>
              <button
                type="button"
                onClick={() =>
                  snapToPeriod(activePeriodIdx < 0 ? 0 : Math.min(periods.length - 1, activePeriodIdx + 1))
                }
                disabled={periods.length === 0 || activePeriodIdx >= periods.length - 1}
                className="inline-flex items-center gap-0.5 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-40"
              >
                Next Cycle
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* ==================== MATRIX TABLE (SINGLE ROCK-SOLID STICKY HEADER & PINNED ID/ACCOUNT) ==================== */}
          <div className="rounded-lg border border-slate-200 bg-white shadow-xs overflow-hidden">
            <div ref={scrollContainerRef} className="max-h-[calc(100vh-22rem)] overflow-auto">
              <table className="w-max min-w-full border-separate border-spacing-0 text-xs">
                <thead>
                  <tr className="text-[11px] font-semibold">
                    <th className="sticky top-0 left-0 z-40 w-[110px] min-w-[110px] border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Account ID
                    </th>
                    <th className="sticky top-0 left-[110px] z-40 w-[150px] min-w-[150px] border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.12)]">
                      Account Number
                    </th>
                    <th className="sticky top-0 z-30 border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Account Number Alt
                    </th>
                    <th className="sticky top-0 z-30 border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Company Name
                    </th>
                    <th className="sticky top-0 z-30 border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Type
                    </th>
                    <th className="sticky top-0 z-30 border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Project Code
                    </th>
                    <th className="sticky top-0 z-30 border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Service Rate
                    </th>
                    <th className="sticky top-0 z-30 border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Account Status
                    </th>
                    <th className="sticky top-0 z-30 border-b border-r border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Active Date
                    </th>
                    <th className="sticky top-0 z-30 border-b border-r-2 border-slate-300 bg-amber-100 px-2.5 py-2.5 text-left text-slate-900 whitespace-nowrap">
                      Inactive Date
                    </th>

                    {periods.map((p) => (
                      <PeriodSubHeaders
                        key={p.periodKey}
                        periodKey={p.periodKey}
                        onMountRef={(el) => {
                          periodHeaderRefs.current[p.periodKey] = el;
                        }}
                      />
                    ))}
                  </tr>
                </thead>

                <tbody>
                  {filteredRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={10 + periods.length * 5}
                        className="px-6 py-10 text-center text-xs text-slate-500"
                      >
                        No Streetlight accounts match the active filters.
                      </td>
                    </tr>
                  ) : (
                    filteredRows.map((row) => (
                      <tr key={row.accntId} className="group hover:bg-blue-50/40">
                        <td className="sticky left-0 z-20 w-[110px] min-w-[110px] border-b border-r border-slate-200 bg-white group-hover:bg-blue-50/40 px-2.5 py-1.5 font-mono text-[11px] font-semibold text-slate-900 whitespace-nowrap">
                          {row.accntId}
                        </td>
                        <td className="sticky left-[110px] z-20 w-[150px] min-w-[150px] border-b border-r border-slate-300 bg-white group-hover:bg-blue-50/40 px-2.5 py-1.5 font-mono text-[11px] text-slate-900 whitespace-nowrap shadow-[2px_0_4px_-2px_rgba(0,0,0,0.08)]">
                          {row.accountNo || '—'}
                        </td>
                        <td className="border-b border-r border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 whitespace-nowrap">
                          {row.accountNoAlt || ''}
                        </td>
                        <td className="border-b border-r border-slate-200 px-2.5 py-1.5 text-slate-800 whitespace-nowrap">
                          {row.companyName || '—'}
                        </td>
                        <td className="border-b border-r border-slate-200 px-2.5 py-1.5 text-slate-700 whitespace-nowrap">
                          {row.utilityType || '—'}
                        </td>
                        <td className="border-b border-r border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-800 whitespace-nowrap">
                          {row.projectCode || '—'}
                        </td>
                        <td className="border-b border-r border-slate-200 px-2.5 py-1.5 text-slate-700 whitespace-nowrap">
                          {row.serviceRate || '—'}
                        </td>
                        <td className="border-b border-r border-slate-200 px-2.5 py-1.5 whitespace-nowrap">
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              row.accountStatus.toUpperCase() === 'ACTIVE'
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-rose-50 text-rose-700'
                            }`}
                          >
                            {row.accountStatus || '—'}
                          </span>
                        </td>
                        <td className="border-b border-r border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 tabular-nums whitespace-nowrap">
                          {row.activeDate}
                        </td>
                        <td className="border-b border-r-2 border-slate-300 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 tabular-nums whitespace-nowrap">
                          {row.inactiveDate}
                        </td>

                        {periods.map((p) => {
                          const cell = row.periods[p.periodKey];
                          return (
                            <PeriodCells
                              key={`${row.accntId}-${p.periodKey}`}
                              cell={cell}
                              fallbackKey={`${p.periodKey}_${row.accountNo}`}
                            />
                          );
                        })}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function PeriodSubHeaders({
  periodKey,
  onMountRef,
}: {
  periodKey: string;
  onMountRef: (el: HTMLTableCellElement | null) => void;
}) {
  return (
    <>
      <th
        ref={onMountRef}
        className="sticky top-0 z-30 border-b border-r border-slate-600 bg-slate-800 px-2.5 py-2.5 text-left text-white whitespace-nowrap"
      >
        {periodKey}
      </th>
      <th className="sticky top-0 z-30 border-b border-r border-slate-600 bg-slate-800 px-2.5 py-2.5 text-right text-white whitespace-nowrap">
        RFP Amount
      </th>
      <th className="sticky top-0 z-30 border-b border-r border-slate-600 bg-slate-800 px-2.5 py-2.5 text-left text-white whitespace-nowrap">
        RFP No
      </th>
      <th className="sticky top-0 z-30 border-b border-r border-slate-600 bg-slate-800 px-2.5 py-2.5 text-left text-white whitespace-nowrap">
        CV No
      </th>
      <th className="sticky top-0 z-30 border-b border-r-2 border-slate-300 bg-slate-800 px-2.5 py-2.5 text-left text-white whitespace-nowrap">
        CV Date
      </th>
    </>
  );
}

function PeriodCells({
  cell,
  fallbackKey,
}: {
  cell: PeriodCellData | undefined;
  fallbackKey: string;
}) {
  return (
    <>
      <td className="border-b border-r border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-500 whitespace-nowrap">
        {cell?.periodAccountKey || fallbackKey}
      </td>
      <td className="border-b border-r border-slate-200 px-2.5 py-1.5 text-right font-mono text-[11px] font-medium text-slate-900 tabular-nums whitespace-nowrap">
        {cell ? formatPeso(cell.rfpAmount) : ''}
      </td>
      <td className="border-b border-r border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-800 whitespace-nowrap">
        {cell ? cell.rfpNos.join('; ') : ''}
      </td>
      <td className="border-b border-r border-slate-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-800 whitespace-nowrap">
        {cell ? cell.cvNos.join('; ') : ''}
      </td>
      <td className="border-b border-r-2 border-slate-300 px-2.5 py-1.5 font-mono text-[11px] text-slate-700 tabular-nums whitespace-nowrap">
        {cell ? cell.cvDates.join('; ') : ''}
      </td>
    </>
  );
}
