import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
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
  extractBaseAccountNo,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  matchesAccountAwareQuery,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseBillMonthValue,
  parseMoneyNumber,
} from '../services/billingService';
import {
  fetchArchiveManifest,
  fetchArchiveYearsOnDemand,
  mergeMigratedWithArchiveRecords,
} from '../services/archiveService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  escapeCsvCell,
  formatDisplayDate,
  formatPeso,
  resolveDeveloperDisplayName,
} from '../utils/billingUi';
import { normalizeSmartSearchPaste, SMART_SEARCH_TOOLTIP } from '../utils/smartSearch';

interface HartReportPanelProps {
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

interface HartPeriodCellData {
  payType: string;
  amountPaid: number | null;
  consumption: string;
  rfpNo: string;
  rfpDate: string;
  cycleFrom: string;
  cycleTo: string;
  dueDate: string;
  cvDate: string;
}

interface HartReportRow {
  accntId: string;
  serviceIdNo: string;
  can: string;
  developerCode: string;
  companyName: string;
  type: string;
  project: string;
  serviceRate: string;
  smeType: string;
  provider: string;
  blkAndLot: string;
  serviceAddress: string;
  accountStatus: string;
  dateActive: string;
  dateInactive: string;
  periods: Record<string, HartPeriodCellData>;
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
    if (st === 'ACTIVE') {
      if (!activeDate) activeDate = entry.date.trim();
      // If reactivated later, clear any older historical inactive date
      inactiveDate = '';
    } else if (
      st.includes('INACTIVE') ||
      st.includes('TERMINAT') ||
      st.includes('DISCONNECT') ||
      st.includes('CLOSED')
    ) {
      inactiveDate = entry.date.trim();
    }
  }

  // Never show an Inactive Date if the account's current status is ACTIVE
  if ((acct.currentStatus || '').trim().toUpperCase() === 'ACTIVE') {
    inactiveDate = '';
  }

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

function compactAccountKey(raw: string): string {
  return extractBaseAccountNo(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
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

const EMPTY_PERIOD_CELL: HartPeriodCellData = {
  payType: '',
  amountPaid: null,
  consumption: '',
  rfpNo: '',
  rfpDate: '',
  cycleFrom: '',
  cycleTo: '',
  dueDate: '',
  cvDate: '',
};

export function HartReportPanel({ snapshot, dbConfig, isLoading }: HartReportPanelProps) {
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
        // Non-blocking
      });
    return () => {
      active = false;
    };
  }, [dbConfig]);

  const availableYears = useMemo(() => {
    const set = new Set<number>();
    const curYear = new Date().getFullYear();
    set.add(curYear);
    set.add(curYear - 1);
    for (const e of archiveManifestEntries) {
      const y = Number(e.year);
      if (Number.isFinite(y) && y >= 2000) set.add(y);
    }
    for (const r of snapshot?.soaAll || []) {
      const y = Number(normalizeYearValue(r.year));
      if (Number.isFinite(y) && y >= 2000) set.add(y);
    }
    for (const r of snapshot?.rfpAll || []) {
      const y = Number(normalizeYearValue(r.year));
      if (Number.isFinite(y) && y >= 2000) set.add(y);
    }
    for (const r of snapshot?.migratedAll || []) {
      const y = Number(normalizeYearValue(r.year));
      if (Number.isFinite(y) && y >= 2000) set.add(y);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [snapshot, archiveManifestEntries]);

  const defaultYear = useMemo(() => {
    const curYear = new Date().getFullYear();
    if (availableYears.includes(curYear)) return curYear;
    if (availableYears.length === 0) return curYear;
    return availableYears[availableYears.length - 1];
  }, [availableYears]);

  const [fromMonthIdx, setFromMonthIdx] = useState<number>(0); // January
  const [fromYear, setFromYear] = useState<number>(defaultYear);
  const [toMonthIdx, setToMonthIdx] = useState<number>(11); // December
  const [toYear, setToYear] = useState<number>(defaultYear);
  const [rangeError, setRangeError] = useState<string | null>(null);

  const [generatedRange, setGeneratedRange] = useState<{
    fromYear: number;
    fromMonthIdx: number;
    toYear: number;
    toMonthIdx: number;
  } | null>(null);

  // Post-generation filters (All accounts: Power & Water, all SME types)
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [developerFilter, setDeveloperFilter] = useState<string>('ALL');
  const [providerFilter, setProviderFilter] = useState<string>('ALL');
  const [smeTypeFilter, setSmeTypeFilter] = useState<string>('ALL');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [activePeriodIdx, setActivePeriodIdx] = useState<number>(-1);
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(50);

  const mergedHistoricalRecords = useMemo<MigratedBillRecord[]>(() => {
    const base = snapshot?.migratedAll || [];
    if (loadedArchiveRecords.length === 0) return base;
    return mergeMigratedWithArchiveRecords(
      base,
      loadedArchiveRecords,
      snapshot?.accountEquivalenceMap
    );
  }, [snapshot?.migratedAll, snapshot?.accountEquivalenceMap, loadedArchiveRecords]);

  const allMasterAccounts = useMemo<MasterAccountRecord[]>(
    () => snapshot?.masterAccounts || [],
    [snapshot?.masterAccounts]
  );

  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const periodHeaderRefs = useRef<Record<string, HTMLTableCellElement | null>>({});

  const periods = useMemo(() => {
    if (!generatedRange) return [];
    return buildPeriodsList(
      generatedRange.fromYear,
      generatedRange.fromMonthIdx,
      generatedRange.toYear,
      generatedRange.toMonthIdx
    );
  }, [generatedRange]);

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
      const targetLeft = Math.max(0, th.offsetLeft - 270);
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
    setPage(1);
    setActivePeriodIdx(-1);
    setGeneratedRange({ fromYear, fromMonthIdx, toYear, toMonthIdx });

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
        // Non-blocking fallback
      } finally {
        setIsLoadingArchiveYears(false);
      }
    } else {
      setLoadedArchiveRecords([]);
      setLoadedArchiveYears([]);
    }
  };

  const allRows = useMemo<HartReportRow[]>(() => {
    if (!snapshot || !generatedRange || periods.length === 0) return [];

    const periodKeySet = new Set(periods.map((p) => p.periodKey.toLowerCase()));

    // Index CV_OR by developer|rfpNo for CV Date fallback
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

    // Index every linked account number -> accntId (exact normalized + punctuation-stripped + equivalence map)
    const acctKeyToId = new Map<string, string>();
    const compactKeyToId = new Map<string, string>();
    const strippedZeroKeyToId = new Map<string, string>();
    const registerAccountAlias = (raw: string, accntId: string) => {
      if (!raw) return;
      const nk = normalizeAccountKey(raw);
      if (nk && !acctKeyToId.has(nk)) acctKeyToId.set(nk, accntId);
      const ck = compactAccountKey(raw);
      if (ck && !compactKeyToId.has(ck)) compactKeyToId.set(ck, accntId);
      const noZero = ck.replace(/^0+/, '');
      if (noZero && noZero.length >= 4 && !strippedZeroKeyToId.has(noZero)) {
        strippedZeroKeyToId.set(noZero, accntId);
      }
    };

    for (const acct of allMasterAccounts) {
      registerAccountAlias(acct.currentAccountNo, acct.accntId);
      registerAccountAlias(acct.currentAccountNoAlt, acct.accntId);
      for (const linked of acct.linkedAccountNos || []) {
        registerAccountAlias(linked, acct.accntId);
      }
      for (const snap of acct.snapshots || []) {
        registerAccountAlias(snap.accountNo, acct.accntId);
        registerAccountAlias(snap.accountNoAlt, acct.accntId);
      }
    }

    // Site -> Developer lookup fallback (matches both SiteCode and SiteName)
    const siteToDevMap = new Map<string, string>();
    for (const s of snapshot.siteLookups || []) {
      if (s.developer) {
        if (s.siteCode) siteToDevMap.set(s.siteCode.trim().toLowerCase(), s.developer.trim());
        if (s.siteName) siteToDevMap.set(s.siteName.trim().toLowerCase(), s.developer.trim());
      }
    }

    const resolveAccntId = (accountNo: string): string | null => {
      const nk = normalizeAccountKey(accountNo);
      if (!nk) return null;
      const direct = acctKeyToId.get(nk);
      if (direct) return direct;
      const equivs = snapshot.accountEquivalenceMap?.get(nk);
      if (equivs) {
        for (const eq of equivs) {
          const hit = acctKeyToId.get(eq);
          if (hit) return hit;
        }
      }
      const ck = compactAccountKey(accountNo);
      if (ck) {
        const cHit = compactKeyToId.get(ck);
        if (cHit) return cHit;
        const noZero = ck.replace(/^0+/, '');
        if (noZero && noZero.length >= 4) {
          const zHit = strippedZeroKeyToId.get(noZero);
          if (zHit) return zHit;
        }
      }
      return null;
    };

    // Fallback developer map learned from live SOA / RFP / Online / Migrated rows per accntId
    const devByAccntId = new Map<string, string>();
    const recordDevForAccnt = (accntId: string, rawDev: string | undefined) => {
      const clean = (rawDev || '').trim();
      if (clean && !devByAccntId.has(accntId)) {
        devByAccntId.set(accntId, clean);
      }
    };

    interface CellAgg {
      payTypes: Set<string>;
      amountSum: number;
      hasAmount: boolean;
      consumptions: Set<string>;
      rfpNos: Set<string>;
      rfpDates: Set<string>;
      cycleFroms: Set<string>;
      cycleTos: Set<string>;
      dueDates: Set<string>;
      cvDates: Set<string>;
      liveRfpSeen: boolean;
    }

    const cellMap = new Map<string, CellAgg>();

    const getOrCreateAgg = (
      accountNo: string,
      yearRaw: string,
      monthRaw: string,
      devRaw?: string
    ): CellAgg | null => {
      const accntId = resolveAccntId(accountNo);
      if (!accntId) return null;
      if (devRaw) recordDevForAccnt(accntId, devRaw);

      const year = normalizeYearValue(yearRaw);
      const month = parseBillMonthValue(monthRaw) || normalizeMonthName(monthRaw);
      if (!year || !month) return null;
      const pKeyLower = `${month}_${year}`.toLowerCase();
      if (!periodKeySet.has(pKeyLower)) return null;

      const mapKey = `${accntId}|${pKeyLower}`;
      let agg = cellMap.get(mapKey);
      if (!agg) {
        agg = {
          payTypes: new Set<string>(),
          amountSum: 0,
          hasAmount: false,
          consumptions: new Set<string>(),
          rfpNos: new Set<string>(),
          rfpDates: new Set<string>(),
          cycleFroms: new Set<string>(),
          cycleTos: new Set<string>(),
          dueDates: new Set<string>(),
          cvDates: new Set<string>(),
          liveRfpSeen: false,
        };
        cellMap.set(mapKey, agg);
      }
      return agg;
    };

    // Index SOA by ID so RFP rows with blank rfpAmount can fall back to linked SOA totalDue
    const soaById = new Map<string, { totalDue: string; developer: string }>();
    for (const s of snapshot.soaAll || []) {
      if (s.soaId) {
        soaById.set(s.soaId.trim().toLowerCase(), {
          totalDue: s.totalDue || '',
          developer: s.developer || '',
        });
      }
    }

    // 1. SOA records (billing cycle, consumption, due date, pay method baseline)
    for (const s of snapshot.soaAll || []) {
      if (s.isCancelled) continue;
      const agg = getOrCreateAgg(s.accountNo, s.year, s.month, s.developer);
      if (!agg) continue;
      if ((s.recommendedPayType || '').trim()) agg.payTypes.add(s.recommendedPayType.trim());
      if ((s.consumption || '').trim() && s.consumption.trim() !== '—') {
        agg.consumptions.add(s.consumption.trim());
      }
      const cFrom = formatDisplayDate(s.from);
      if (cFrom) agg.cycleFroms.add(cFrom);
      const cTo = formatDisplayDate(s.to);
      if (cTo) agg.cycleTos.add(cTo);
      const dDate = formatDisplayDate(s.dueDate);
      if (dDate) agg.dueDates.add(dDate);
    }

    // 2. Live RFP_Request records (authoritative for live RFPs & CV dates)
    for (const r of snapshot.rfpAll || []) {
      if (r.isCancelled) continue;
      const linkedSoa = r.requestId ? soaById.get(r.requestId.trim().toLowerCase()) : undefined;
      const agg = getOrCreateAgg(
        r.accountNo,
        r.year,
        r.month,
        r.developer || linkedSoa?.developer
      );
      if (!agg) continue;
      agg.liveRfpSeen = true;

      if ((r.payType || '').trim()) agg.payTypes.add(r.payType.trim());
      const amt = parseMoneyNumber(r.rfpAmount) ?? parseMoneyNumber(linkedSoa?.totalDue);
      if (amt !== null) {
        agg.amountSum += amt;
        agg.hasAmount = true;
      }
      if ((r.consumption || '').trim() && r.consumption.trim() !== '—') {
        agg.consumptions.add(r.consumption.trim());
      }
      const rfpNo = (r.rfpNo || '').trim();
      if (rfpNo) agg.rfpNos.add(rfpNo);
      const rfpDate = formatDisplayDate(r.rfpDate);
      if (rfpDate) agg.rfpDates.add(rfpDate);
      const dFrom = formatDisplayDate(r.dateFrom);
      if (dFrom) agg.cycleFroms.add(dFrom);
      const dTo = formatDisplayDate(r.dateTo);
      if (dTo) agg.cycleTos.add(dTo);
      const dDue = formatDisplayDate(r.dueDate);
      if (dDue) agg.dueDates.add(dDue);

      let cvDate = formatDisplayDate(r.cvDate);
      if (!cvDate && rfpNo) {
        const devLower = (r.developer || '').trim().toLowerCase();
        const rfpLower = rfpNo.toLowerCase();
        const cvMatches =
          cvByRfpKey.get(`${devLower}|${rfpLower}`) || cvByRfpKey.get(`|${rfpLower}`) || [];
        const matchedDate = cvMatches.find((c) => (c.cvDate || '').trim())?.cvDate || '';
        cvDate = formatDisplayDate(matchedDate);
      }
      if (cvDate) agg.cvDates.add(cvDate);
    }

    // 3. Online_Payment paid rows (fill Amount Paid & Pay Type when paid online before RFP)
    for (const op of snapshot.onlinePaymentRows || []) {
      if (isMovedToChequeStatus(op.status)) continue;
      if (!isOnlinePaymentRecordPaid(op)) continue;
      const agg = getOrCreateAgg(op.accountNo, op.year, op.month, op.developer);
      if (!agg) continue;
      if ((op.payType || '').trim()) agg.payTypes.add(op.payType.trim());
      if (!agg.liveRfpSeen) {
        const paidAmt = parseMoneyNumber(op.actualAmountPaid) ?? parseMoneyNumber(op.totalDue);
        if (paidAmt !== null) {
          agg.amountSum += paidAmt;
          agg.hasAmount = true;
        }
      }
    }

    // 4. Historical Migrated_Bills_2026 + Archive_YYYY (skip cancelled/superseded/promoted or live-covered)
    for (const m of mergedHistoricalRecords) {
      if (m.isCancelled || m.isDuplicateSuperseded || m.isPromotedToLive) continue;
      const agg = getOrCreateAgg(m.accountNo, m.year, m.month, m.developer);
      if (!agg) continue;
      if (agg.liveRfpSeen) continue;

      const mPayType = (m.payType || '').trim();
      if (mPayType) agg.payTypes.add(mPayType);
      const amt = parseMoneyNumber(m.rfpAmount) ?? parseMoneyNumber(m.amount);
      if (amt !== null) {
        agg.amountSum += amt;
        agg.hasAmount = true;
      }
      if ((m.consumption || '').trim() && m.consumption.trim() !== '—') {
        agg.consumptions.add(m.consumption.trim());
      }
      if ((m.rfpNo || '').trim()) agg.rfpNos.add(m.rfpNo.trim());
      const rDate = formatDisplayDate(m.rfpDate);
      if (rDate) agg.rfpDates.add(rDate);
      const dFrom = formatDisplayDate(m.dateFrom);
      if (dFrom) agg.cycleFroms.add(dFrom);
      const dTo = formatDisplayDate(m.dateTo);
      if (dTo) agg.cycleTos.add(dTo);
      const dDue = formatDisplayDate(m.dueDate);
      if (dDue) agg.dueDates.add(dDue);
      const cDate = formatDisplayDate(m.cvDate);
      if (cDate) agg.cvDates.add(cDate);
    }

    const rows: HartReportRow[] = allMasterAccounts.map((acct) => {
      const { activeDate, inactiveDate } = extractActiveAndInactiveDates(acct);
      const rowPeriods: Record<string, HartPeriodCellData> = {};

      for (const p of periods) {
        const agg = cellMap.get(`${acct.accntId}|${p.periodKey.toLowerCase()}`);
        if (!agg) {
          rowPeriods[p.periodKey] = EMPTY_PERIOD_CELL;
        } else {
          rowPeriods[p.periodKey] = {
            payType: Array.from(agg.payTypes).join(', '),
            amountPaid: agg.hasAmount ? Number(agg.amountSum.toFixed(2)) : null,
            consumption: Array.from(agg.consumptions).join(', '),
            rfpNo: Array.from(agg.rfpNos).join(', '),
            rfpDate: Array.from(agg.rfpDates).join(', '),
            cycleFrom: Array.from(agg.cycleFroms).join(', '),
            cycleTo: Array.from(agg.cycleTos).join(', '),
            dueDate: Array.from(agg.dueDates).join(', '),
            cvDate: Array.from(agg.cvDates).join(', '),
          };
        }
      }

      const rawDev =
        (acct.developer || '').trim() ||
        (acct.site ? siteToDevMap.get(acct.site.trim().toLowerCase()) || '' : '') ||
        devByAccntId.get(acct.accntId) ||
        '';
      const resolvedCompany = resolveDeveloperDisplayName(rawDev, '');

      return {
        accntId: acct.accntId,
        serviceIdNo: acct.currentAccountNo || '',
        can: acct.currentAccountNoAlt || '',
        developerCode: rawDev,
        companyName: resolvedCompany,
        type: acct.utilityType || '',
        project: acct.site || '',
        serviceRate: acct.modifier || '',
        smeType: acct.smeType || acct.group || '',
        provider: acct.biller || '',
        blkAndLot: acct.currentLocation || '',
        serviceAddress: acct.currentUsedFor || acct.area || '',
        accountStatus: acct.currentStatus || '',
        dateActive: activeDate,
        dateInactive: inactiveDate,
        periods: rowPeriods,
      };
    });

    rows.sort((a, b) => {
      // Keep ACTIVE accounts ahead of INACTIVE/TERMINATED and push blank Company Name to bottom
      const aActive = a.accountStatus.trim().toUpperCase() === 'ACTIVE' ? 0 : 1;
      const bActive = b.accountStatus.trim().toUpperCase() === 'ACTIVE' ? 0 : 1;
      if (aActive !== bActive) return aActive - bActive;
      const aHasCo = a.companyName ? 0 : 1;
      const bHasCo = b.companyName ? 0 : 1;
      if (aHasCo !== bHasCo) return aHasCo - bHasCo;
      const devCmp = a.companyName.localeCompare(b.companyName);
      if (devCmp !== 0) return devCmp;
      const provCmp = a.provider.localeCompare(b.provider);
      if (provCmp !== 0) return provCmp;
      return a.serviceIdNo.localeCompare(b.serviceIdNo);
    });

    return rows;
  }, [snapshot, generatedRange, periods, allMasterAccounts, mergedHistoricalRecords]);

  // Dynamic filter options
  const filterOptions = useMemo(() => {
    const types = new Set<string>();
    const devs = new Set<string>();
    const providers = new Set<string>();
    const smes = new Set<string>();
    const statuses = new Set<string>();
    for (const r of allRows) {
      if (r.type) types.add(r.type);
      if (r.companyName) devs.add(r.companyName);
      if (r.provider) providers.add(r.provider);
      if (r.smeType) smes.add(r.smeType);
      if (r.accountStatus) statuses.add(r.accountStatus);
    }
    return {
      types: Array.from(types).sort(),
      devs: Array.from(devs).sort(),
      providers: Array.from(providers).sort(),
      smes: Array.from(smes).sort(),
      statuses: Array.from(statuses).sort(),
    };
  }, [allRows]);

  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allRows.filter((r) => {
      if (typeFilter !== 'ALL' && r.type !== typeFilter) return false;
      if (developerFilter !== 'ALL' && r.companyName !== developerFilter) return false;
      if (providerFilter !== 'ALL' && r.provider !== providerFilter) return false;
      if (smeTypeFilter !== 'ALL' && r.smeType !== smeTypeFilter) return false;
      if (statusFilter !== 'ALL' && r.accountStatus !== statusFilter) return false;
      if (!q) return true;
      return matchesAccountAwareQuery(
        [
          r.serviceIdNo,
          r.can,
          r.companyName,
          r.project,
          r.provider,
          r.blkAndLot,
          r.serviceAddress,
          r.smeType,
        ].join(' '),
        [r.serviceIdNo, r.can],
        q,
        snapshot,
        {
          fields: {
            acc: `${r.serviceIdNo} ${r.can}`,
            dev: r.companyName,
            site: r.project,
            biller: r.provider,
            sme: r.smeType,
            status: r.accountStatus,
            type: r.type,
          },
          flags: {
            can: Boolean((r.can || '').trim()),
          },
        }
      );
    });
  }, [allRows, snapshot, typeFilter, developerFilter, providerFilter, smeTypeFilter, statusFilter, searchQuery]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedRows = useMemo(
    () => filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filteredRows, safePage, pageSize]
  );

  const handleExportCsv = () => {
    if (filteredRows.length === 0 || periods.length === 0) return;

    const fixedHeaders = [
      'Service ID No.',
      'CAN',
      'Company Name',
      'Type',
      'Project',
      'Service Rate',
      'SME Type',
      'Provider',
      'Blk & Lot',
      'Service Address',
      'Account Status',
      'Date Active',
      'Date Inactive',
    ];

    const groupRow: string[] = Array(fixedHeaders.length).fill('');
    const headerRow: string[] = [...fixedHeaders];

    for (const p of periods) {
      const label = `${p.monthName} ${p.year}`;
      groupRow.push(label, '', '', '', '', '', '', '', '');
      headerRow.push(
        'Pay type',
        'Amount Paid',
        'Consumption',
        'RFP No.',
        'RFP Date',
        'From',
        'To',
        'Due Date',
        'CV Date'
      );
    }

    const csvLines: string[] = [
      groupRow.map(escapeCsvCell).join(','),
      headerRow.map(escapeCsvCell).join(','),
    ];

    for (const r of filteredRows) {
      const line: string[] = [
        r.serviceIdNo,
        r.can,
        r.companyName,
        r.type,
        r.project,
        r.serviceRate,
        r.smeType,
        r.provider,
        r.blkAndLot,
        r.serviceAddress,
        r.accountStatus,
        r.dateActive,
        r.dateInactive,
      ];
      for (const p of periods) {
        const cell = r.periods[p.periodKey] || EMPTY_PERIOD_CELL;
        line.push(
          cell.payType,
          cell.amountPaid !== null ? cell.amountPaid.toFixed(2) : '',
          cell.consumption,
          cell.rfpNo,
          cell.rfpDate,
          cell.cycleFrom,
          cell.cycleTo,
          cell.dueDate,
          cell.cvDate
        );
      }
      csvLines.push(line.map(escapeCsvCell).join(','));
    }

    const csvContent = `\uFEFF${csvLines.join('\r\n')}`;
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const fromSlug = `${SOA_MONTH_OPTIONS[generatedRange!.fromMonthIdx].slice(0, 3)}${generatedRange!.fromYear}`;
    const toSlug = `${SOA_MONTH_OPTIONS[generatedRange!.toMonthIdx].slice(0, 3)}${generatedRange!.toYear}`;
    a.href = url;
    a.download = `HART_Report_${fromSlug}_to_${toSlug}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Period Range & Generate Bar */}
      <div className="rfp-print-hide rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="mb-1 flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                <CalendarRange className="h-3.5 w-3.5 text-blue-700" />
                From Period
              </label>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="From month"
                  value={fromMonthIdx}
                  onChange={(e) => setFromMonthIdx(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
                >
                  {SOA_MONTH_OPTIONS.map((m, idx) => (
                    <option key={m} value={idx}>
                      {m}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="From year"
                  value={fromYear}
                  onChange={(e) => setFromYear(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-medium text-slate-800"
                >
                  {availableYears.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                To Period
              </label>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="To month"
                  value={toMonthIdx}
                  onChange={(e) => setToMonthIdx(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
                >
                  {SOA_MONTH_OPTIONS.map((m, idx) => (
                    <option key={m} value={idx}>
                      {m}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="To year"
                  value={toYear}
                  onChange={(e) => setToYear(Number(e.target.value))}
                  className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-medium text-slate-800"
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
              disabled={isLoading || !snapshot || isLoadingArchiveYears}
              onClick={() => void handleGenerate()}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-blue-800 disabled:opacity-50"
            >
              {isLoadingArchiveYears ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Play className="h-3.5 w-3.5" />
              )}
              Generate HART Report
            </button>
          </div>

          {generatedRange && (
            <div className="flex flex-wrap items-center gap-2">
              {loadedArchiveYears.length > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-medium text-indigo-800">
                  <Archive className="h-3 w-3" />
                  Archive: {loadedArchiveYears.join(', ')}
                </span>
              )}
              <button
                type="button"
                disabled={filteredRows.length === 0}
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100 disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" />
                Export CSV ({filteredRows.length})
              </button>
            </div>
          )}
        </div>

        {rangeError && (
          <p className="mt-2 text-xs font-medium text-red-700">{rangeError}</p>
        )}
      </div>

      {/* Generated Matrix */}
      {!generatedRange ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white px-6 py-14 text-center dark:border-slate-700 dark:bg-slate-900">
          <FileSpreadsheet className="mx-auto h-8 w-8 text-blue-600 opacity-80" />
          <h3 className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
            Select a Date Range to Generate HART Report
          </h3>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            Generates all {allMasterAccounts.length} accounts across 13 master columns and 9 per-month billing columns (Pay type, Amount Paid, Consumption, RFP No., RFP Date, From, To, Due Date, CV Date).
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {/* Filters + Snap-to-Cycle Bar */}
          <div className="rfp-print-hide rounded-xl border border-slate-200 bg-white p-3 space-y-2.5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[220px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  onPaste={(e) => {
                    const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                    if (normalized) {
                      e.preventDefault();
                      setSearchQuery(normalized);
                      setPage(1);
                    }
                  }}
                  title={SMART_SEARCH_TOOLTIP}
                  placeholder="Search Service ID, CAN, Company, Project, Provider (smart search: comma, -word, HAS can)..."
                  className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchQuery('');
                      setPage(1);
                    }}
                    aria-label="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>

              <Filter className="h-3.5 w-3.5 text-slate-400 shrink-0" />

              <select
                aria-label="Filter by type"
                value={typeFilter}
                onChange={(e) => {
                  setTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800"
              >
                <option value="ALL">All Types</option>
                {filterOptions.types.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by company"
                value={developerFilter}
                onChange={(e) => {
                  setDeveloperFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800"
              >
                <option value="ALL">All Companies</option>
                {filterOptions.devs.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by provider"
                value={providerFilter}
                onChange={(e) => {
                  setProviderFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800"
              >
                <option value="ALL">All Providers</option>
                {filterOptions.providers.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by SME type"
                value={smeTypeFilter}
                onChange={(e) => {
                  setSmeTypeFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800"
              >
                <option value="ALL">All SME Types</option>
                {filterOptions.smes.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by account status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-800"
              >
                <option value="ALL">All Statuses</option>
                {filterOptions.statuses.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            {/* Snap-to-Cycle Navigation */}
            <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2 dark:border-slate-800">
              <span className="text-[11px] font-semibold text-slate-500">Jump to:</span>
              <button
                type="button"
                onClick={snapToMaster}
                className={`rounded px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                  activePeriodIdx === -1
                    ? 'bg-slate-900 text-white'
                    : 'border border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                }`}
              >
                Master Info
              </button>
              <button
                type="button"
                disabled={activePeriodIdx <= 0}
                onClick={() => snapToPeriod(Math.max(0, activePeriodIdx - 1))}
                className="rounded border border-slate-200 bg-white p-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                title="Previous month"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <div className="flex flex-wrap items-center gap-1">
                {periods.map((p, idx) => (
                  <button
                    key={p.periodKey}
                    type="button"
                    onClick={() => snapToPeriod(idx)}
                    className={`rounded px-2 py-0.5 font-mono text-[11px] font-medium transition-colors ${
                      activePeriodIdx === idx
                        ? 'bg-blue-700 text-white'
                        : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {p.monthName.slice(0, 3)} {p.year}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={activePeriodIdx >= periods.length - 1}
                onClick={() => snapToPeriod(Math.min(periods.length - 1, activePeriodIdx + 1))}
                className="rounded border border-slate-200 bg-white p-0.5 text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                title="Next month"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Matrix Table */}
          <div className="report-print-sheet overflow-hidden rounded-xl border border-slate-300 bg-white shadow-xs">
            <div ref={scrollContainerRef} className="max-h-[68vh] overflow-auto">
              <table className="report-ledger-table w-max border-collapse text-[11px]">
                <thead className="sticky top-0 z-20">
                  {/* Group Header Row */}
                  <tr className="bg-neutral-900 text-white">
                    <th
                      colSpan={2}
                      className="sticky left-0 z-30 border-r border-neutral-600 bg-neutral-900 px-3 py-1.5 text-left text-[10px] font-bold uppercase tracking-wider report-sticky-shadow"
                    >
                      HART ({filteredRows.length})
                    </th>
                    <th
                      colSpan={11}
                      className="border-r border-neutral-700 bg-neutral-900 px-3 py-1.5 text-left text-[10px] font-bold uppercase tracking-wider"
                    >
                      Account Details
                    </th>
                    {periods.map((p) => (
                      <th
                        key={p.periodKey}
                        ref={(el) => {
                          periodHeaderRefs.current[p.periodKey] = el;
                        }}
                        colSpan={9}
                        className="border-l-2 border-neutral-600 bg-neutral-800 px-2.5 py-1.5 text-center font-mono text-[11px] font-bold"
                      >
                        {p.monthName} {p.year}
                      </th>
                    ))}
                  </tr>

                  {/* Column Header Row (exact requested headers) */}
                  <tr className="bg-neutral-800 text-[10.5px] font-semibold text-white">
                    <th className="sticky left-0 z-30 w-[140px] min-w-[140px] border-r border-neutral-700 bg-neutral-800 px-2.5 py-1.5 text-left whitespace-nowrap">
                      Service ID No.
                    </th>
                    <th className="sticky left-[140px] z-30 w-[130px] min-w-[130px] border-r border-neutral-600 bg-neutral-800 px-2.5 py-1.5 text-left whitespace-nowrap report-sticky-shadow">
                      CAN
                    </th>
                    <th className="border-r border-neutral-700 px-2.5 py-1.5 text-left whitespace-nowrap">
                      Company Name
                    </th>
                    <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                      Type
                    </th>
                    <th className="border-r border-neutral-700 px-2 py-1.5 text-left whitespace-nowrap">
                      Project
                    </th>
                    <th className="border-r border-neutral-700 px-2 py-1.5 text-left whitespace-nowrap">
                      Service Rate
                    </th>
                    <th className="border-r border-neutral-700 px-2 py-1.5 text-left whitespace-nowrap">
                      SME Type
                    </th>
                    <th className="border-r border-neutral-700 px-2.5 py-1.5 text-left whitespace-nowrap">
                      Provider
                    </th>
                    <th className="border-r border-neutral-700 px-2.5 py-1.5 text-left whitespace-nowrap">
                      Blk &amp; Lot
                    </th>
                    <th className="border-r border-neutral-700 px-2.5 py-1.5 text-left whitespace-nowrap">
                      Service Address
                    </th>
                    <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                      Account Status
                    </th>
                    <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                      Date Active
                    </th>
                    <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                      Date Inactive
                    </th>

                    {periods.map((p) => (
                      <Fragment key={p.periodKey}>
                        <th className="border-l-2 border-neutral-600 border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                          Pay type
                        </th>
                        <th className="border-r border-neutral-700 px-2 py-1.5 text-right whitespace-nowrap">
                          Amount Paid
                        </th>
                        <th className="border-r border-neutral-700 px-2 py-1.5 text-right whitespace-nowrap">
                          Consumption
                        </th>
                        <th className="border-r border-neutral-700 px-2 py-1.5 text-left whitespace-nowrap">
                          RFP No.
                        </th>
                        <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                          RFP Date
                        </th>
                        <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                          From
                        </th>
                        <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                          To
                        </th>
                        <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                          Due Date
                        </th>
                        <th className="border-r border-neutral-700 px-2 py-1.5 text-center whitespace-nowrap">
                          CV Date
                        </th>
                      </Fragment>
                    ))}
                  </tr>
                </thead>
                <tbody className="text-neutral-900">
                  {pagedRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={13 + periods.length * 9}
                        className="px-4 py-10 text-center text-xs text-neutral-500"
                      >
                        No accounts match the selected filters.
                      </td>
                    </tr>
                  ) : (
                    pagedRows.map((row, rowIdx) => {
                      const isAlt = rowIdx % 2 === 1;
                      const stickyBg = isAlt ? 'report-row-alt' : 'bg-white';
                      return (
                        <tr key={row.accntId} className={isAlt ? 'report-row-alt' : 'bg-white'}>
                          <td
                            className={`sticky left-0 z-10 w-[140px] min-w-[140px] px-2.5 py-1.5 font-mono font-semibold whitespace-nowrap ${stickyBg}`}
                          >
                            {row.serviceIdNo || '—'}
                          </td>
                          <td
                            className={`sticky left-[140px] z-10 w-[130px] min-w-[130px] px-2.5 py-1.5 font-mono whitespace-nowrap report-sticky-shadow ${stickyBg}`}
                          >
                            {row.can || ''}
                          </td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap font-medium">
                            {row.companyName || '—'}
                          </td>
                          <td className="px-2 py-1.5 text-center uppercase whitespace-nowrap">
                            {row.type || '—'}
                          </td>
                          <td className="px-2 py-1.5 whitespace-nowrap">{row.project || '—'}</td>
                          <td className="px-2 py-1.5 whitespace-nowrap">
                            {row.serviceRate || '—'}
                          </td>
                          <td className="px-2 py-1.5 whitespace-nowrap">{row.smeType || '—'}</td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap">{row.provider || '—'}</td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap">{row.blkAndLot || ''}</td>
                          <td className="max-w-[220px] truncate px-2.5 py-1.5" title={row.serviceAddress}>
                            {row.serviceAddress || ''}
                          </td>
                          <td className="px-2 py-1.5 text-center font-medium uppercase whitespace-nowrap">
                            {row.accountStatus || '—'}
                          </td>
                          <td className="px-2 py-1.5 text-center font-mono tabular-nums whitespace-nowrap">
                            {row.dateActive || ''}
                          </td>
                          <td className="px-2 py-1.5 text-center font-mono tabular-nums whitespace-nowrap">
                            {row.dateInactive || ''}
                          </td>

                          {periods.map((p) => {
                            const cell = row.periods[p.periodKey] || EMPTY_PERIOD_CELL;
                            return (
                              <Fragment key={`${row.accntId}-${p.periodKey}`}>
                                <td className="border-l-2 border-neutral-300 px-2 py-1.5 text-center whitespace-nowrap">
                                  {cell.payType}
                                </td>
                                <td className="px-2 py-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                                  {cell.amountPaid !== null ? formatPeso(cell.amountPaid) : ''}
                                </td>
                                <td className="px-2 py-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                                  {cell.consumption}
                                </td>
                                <td className="px-2 py-1.5 font-mono whitespace-nowrap">
                                  {cell.rfpNo}
                                </td>
                                <td className="px-2 py-1.5 text-center font-mono tabular-nums whitespace-nowrap">
                                  {cell.rfpDate}
                                </td>
                                <td className="px-2 py-1.5 text-center font-mono tabular-nums whitespace-nowrap">
                                  {cell.cycleFrom}
                                </td>
                                <td className="px-2 py-1.5 text-center font-mono tabular-nums whitespace-nowrap">
                                  {cell.cycleTo}
                                </td>
                                <td className="px-2 py-1.5 text-center font-mono tabular-nums whitespace-nowrap">
                                  {cell.dueDate}
                                </td>
                                <td className="px-2 py-1.5 text-center font-mono tabular-nums whitespace-nowrap">
                                  {cell.cvDate}
                                </td>
                              </Fragment>
                            );
                          })}
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination Footer */}
            {filteredRows.length > 0 && (
              <div className="rfp-print-hide flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
                <div className="tabular-nums">
                  Showing{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {(safePage - 1) * pageSize + 1}–{Math.min(filteredRows.length, safePage * pageSize)}
                  </span>{' '}
                  of{' '}
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {filteredRows.length}
                  </span>{' '}
                  accounts · {periods.length} month{periods.length === 1 ? '' : 's'}
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px]">
                    <span>Rows</span>
                    <select
                      value={pageSize}
                      onChange={(e) => {
                        setPageSize(Number(e.target.value));
                        setPage(1);
                      }}
                      className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-xs text-slate-800 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                    >
                      <option value={50}>50</option>
                      <option value={100}>100</option>
                      <option value={250}>250</option>
                    </select>
                  </label>
                  <div className="inline-flex items-center gap-1">
                    <button
                      type="button"
                      disabled={safePage <= 1}
                      onClick={() => setPage(safePage - 1)}
                      className="inline-flex items-center gap-0.5 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Prev
                    </button>
                    <span className="px-2 font-mono text-[11px] font-semibold tabular-nums">
                      {safePage} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={safePage >= totalPages}
                      onClick={() => setPage(safePage + 1)}
                      className="inline-flex items-center gap-0.5 rounded border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
                    >
                      Next
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
