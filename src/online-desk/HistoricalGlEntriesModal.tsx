import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Download,
  History,
  Layers,
  List,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import {
  GlTrackerRecord,
  OnlineReplenishmentRecord,
  RfpBatchGroup,
} from '../types/billing';
import {
  formatPesoDisplay,
  parseSheetDateToIso,
} from '../services/billingService';
import {
  exportRowsToCsv,
  formatDisplayDate,
  getTodayIsoDate,
} from '../utils/billingUi';
import {
  extractBareRfpNo,
  normalizeGlRfpKey,
} from '../services/onlineDeskService';
import { NumericDateInput } from '../components/NumericDateInput';

type HistoryScope = 'all' | 'pending' | 'replenished' | 'historical';
type HistoryViewMode = 'chronological' | 'grouped';

interface EnrichedGlEntry {
  key: string;
  record: GlTrackerRecord;
  rfpKey: string;
  developer: string;
  rfpNo: string;
  glDateIso: string;
  dateCheckedIso: string;
  effectiveDateIso: string;
  stageDays: number | null;
  stageOrigin: 'rfp' | 'prev' | null;
  stageIndex: number;
  totalStagesForRfp: number;
  rfpStatus: 'pending' | 'replenished' | 'historical';
  rfpDate: string;
  rfpAmount: number | null;
  dateReplenished: string;
  sourceFund: string;
}

export interface HistoricalGlFocusRfp {
  rfpKey: string;
  rfpNo: string;
  developer: string;
  rfpDate?: string;
  totalAmount?: number;
}

interface HistoricalGlEntriesModalProps {
  open: boolean;
  onClose: () => void;
  glTrackerRows: GlTrackerRecord[];
  onlineRfpGroups: RfpBatchGroup[];
  onlineReplenishmentRows: OnlineReplenishmentRecord[];
  rfpSourceFundMap: Record<string, string>;
  initialDeveloper?: string;
  focusRfp?: HistoricalGlFocusRfp | null;
  onClearFocusRfp?: () => void;
  mobileView?: boolean;
  mobilePreviewFrame?: boolean;
}

function daysBetweenIso(fromIso: string, toIso: string): number | null {
  const a = parseSheetDateToIso(fromIso);
  const b = parseSheetDateToIso(toIso);
  if (!a || !b) return null;
  const da = new Date(`${a}T00:00:00`);
  const db = new Date(`${b}T00:00:00`);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return null;
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

function parseRfpKeyParts(rfpKey: string): { developer: string; rfpNo: string } {
  const trimmed = (rfpKey || '').trim();
  const dashIdx = trimmed.indexOf('-');
  if (dashIdx > 0 && dashIdx < trimmed.length - 1) {
    return {
      developer: trimmed.slice(0, dashIdx).trim().toUpperCase(),
      rfpNo: trimmed.slice(dashIdx + 1).trim(),
    };
  }
  return { developer: '', rfpNo: trimmed };
}

export function HistoricalGlEntriesModal({
  open,
  onClose,
  glTrackerRows,
  onlineRfpGroups,
  onlineReplenishmentRows,
  rfpSourceFundMap,
  initialDeveloper = 'ALL',
  focusRfp = null,
  onClearFocusRfp,
  mobileView = false,
  mobilePreviewFrame = false,
}: HistoricalGlEntriesModalProps) {
  const [search, setSearch] = useState('');
  const [devFilter, setDevFilter] = useState(initialDeveloper || 'ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [scopeFilter, setScopeFilter] = useState<HistoryScope>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [viewMode, setViewMode] = useState<HistoryViewMode>('chronological');

  // Sync filters when opening or switching between All RFPs vs. single-RFP history
  useEffect(() => {
    if (!open) return;
    if (focusRfp) {
      setSearch('');
      setDevFilter('ALL');
      setStatusFilter('ALL');
      setScopeFilter('all');
      setDateFrom('');
      setDateTo('');
      setViewMode('chronological');
    } else {
      setDevFilter(initialDeveloper || 'ALL');
    }
  }, [open, initialDeveloper, focusRfp?.rfpKey]);

  // Escape-to-close handler
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const enrichedEntries = useMemo<EnrichedGlEntry[]>(() => {
    const rfpByKey = new Map<string, RfpBatchGroup>();
    const rfpByBareNo = new Map<string, RfpBatchGroup>();
    for (const g of onlineRfpGroups || []) {
      const nk = normalizeGlRfpKey(g.groupKey);
      if (nk) rfpByKey.set(nk, g);
      const bare = normalizeGlRfpKey(g.rfpNo);
      if (bare && !rfpByBareNo.has(bare)) rfpByBareNo.set(bare, g);
    }
    const repByKey = new Map<string, OnlineReplenishmentRecord>();
    const repByBareNo = new Map<string, OnlineReplenishmentRecord>();
    for (const r of onlineReplenishmentRows || []) {
      const nk = normalizeGlRfpKey(r.rfpKey);
      if (nk) repByKey.set(nk, r);
      const bare = normalizeGlRfpKey(r.rfpNo) || extractBareRfpNo(r.rfpKey);
      if (bare && !repByBareNo.has(bare)) repByBareNo.set(bare, r);
    }
    const normalizedSourceFund = new Map<string, string>();
    Object.entries(rfpSourceFundMap || {}).forEach(([rk, sf]) => {
      const nk = normalizeGlRfpKey(rk);
      if (nk && sf) normalizedSourceFund.set(nk, sf);
    });

    // Group raw rows by normalized rfpKey in chronological order so we can compute stage-to-stage day deltas
    const grouped = new Map<string, GlTrackerRecord[]>();
    for (const row of glTrackerRows || []) {
      const k = normalizeGlRfpKey(row.rfpKey) || '__unknown__';
      const list = grouped.get(k) || [];
      list.push(row);
      grouped.set(k, list);
    }

    const out: EnrichedGlEntry[] = [];
    for (const [k, list] of grouped.entries()) {
      const sortedAsc = [...list].sort((a, b) => {
        const da = parseSheetDateToIso(a.glDate) || parseSheetDateToIso(a.dateChecked) || '';
        const db = parseSheetDateToIso(b.glDate) || parseSheetDateToIso(b.dateChecked) || '';
        if (da !== db) return da.localeCompare(db);
        return (a.rowIndex || 0) - (b.rowIndex || 0);
      });

      const bareKey = extractBareRfpNo(k);
      const rfpGroup = rfpByKey.get(k) || (bareKey ? rfpByBareNo.get(bareKey) : undefined);
      const repRow =
        repByKey.get(k) ||
        (rfpGroup ? repByKey.get(normalizeGlRfpKey(rfpGroup.groupKey)) : undefined) ||
        (bareKey ? repByBareNo.get(bareKey) : undefined);
      const isReplenished = Boolean(
        repRow && (repRow.dateReplenished || /replenished/i.test(repRow.replenishmentStatus))
      );
      const rfpStatus: EnrichedGlEntry['rfpStatus'] = isReplenished
        ? 'replenished'
        : rfpGroup
        ? 'pending'
        : 'historical';

      const rfpDate = rfpGroup?.rfpDate || repRow?.rfpDate || '';
      const rfpAmount =
        rfpGroup !== undefined
          ? rfpGroup.totalAmount
          : repRow && repRow.rfpTotalAmount > 0
          ? repRow.rfpTotalAmount
          : null;
      const dateReplenished = repRow?.dateReplenished || '';
      const sourceFund =
        normalizedSourceFund.get(k) ||
        (rfpGroup ? normalizedSourceFund.get(normalizeGlRfpKey(rfpGroup.groupKey)) : '') ||
        repRow?.sourceFund ||
        '';

      sortedAsc.forEach((rec, idx) => {
        const parsed = parseRfpKeyParts(rec.rfpKey);
        const developer =
          (rfpGroup?.developer || repRow?.developer || parsed.developer || '').toUpperCase();
        const rfpNo = rfpGroup?.rfpNo || repRow?.rfpNo || parsed.rfpNo;
        const glDateIso = parseSheetDateToIso(rec.glDate) || '';
        const dateCheckedIso = parseSheetDateToIso(rec.dateChecked) || '';
        const effectiveDateIso = glDateIso || dateCheckedIso || '';

        const prevRec = idx > 0 ? sortedAsc[idx - 1] : null;
        const prevDateIso = prevRec
          ? parseSheetDateToIso(prevRec.glDate) || parseSheetDateToIso(prevRec.dateChecked) || ''
          : '';

        let stageDays: number | null = null;
        let stageOrigin: 'rfp' | 'prev' | null = null;
        if (idx > 0 && prevDateIso && effectiveDateIso) {
          stageDays = daysBetweenIso(prevDateIso, effectiveDateIso);
          stageOrigin = 'prev';
        } else if (idx === 0 && rfpDate && effectiveDateIso) {
          stageDays = daysBetweenIso(rfpDate, effectiveDateIso);
          stageOrigin = 'rfp';
        }

        out.push({
          key: `${rec.rowIndex ?? idx}-${rec.rfpKey}-${idx}`,
          record: rec,
          rfpKey: rec.rfpKey,
          developer,
          rfpNo,
          glDateIso,
          dateCheckedIso,
          effectiveDateIso,
          stageDays,
          stageOrigin,
          stageIndex: idx + 1,
          totalStagesForRfp: sortedAsc.length,
          rfpStatus,
          rfpDate,
          rfpAmount,
          dateReplenished,
          sourceFund,
        });
      });
    }

    // Default chronological sort: newest effective date first, then highest rowIndex first
    return out.sort((a, b) => {
      const da = a.effectiveDateIso || '0000-00-00';
      const db = b.effectiveDateIso || '0000-00-00';
      if (da !== db) return db.localeCompare(da);
      const ca = a.dateCheckedIso || '0000-00-00';
      const cb = b.dateCheckedIso || '0000-00-00';
      if (ca !== cb) return cb.localeCompare(ca);
      return (b.record.rowIndex || 0) - (a.record.rowIndex || 0);
    });
  }, [glTrackerRows, onlineRfpGroups, onlineReplenishmentRows, rfpSourceFundMap]);

  const developerOptions = useMemo(() => {
    const s = new Set<string>();
    enrichedEntries.forEach((e) => {
      if (e.developer) s.add(e.developer);
    });
    return Array.from(s).sort();
  }, [enrichedEntries]);

  const statusOptions = useMemo(() => {
    const s = new Set<string>();
    enrichedEntries.forEach((e) => {
      if (e.record.glStatus) s.add(e.record.glStatus);
    });
    return Array.from(s).sort();
  }, [enrichedEntries]);

  const scopedEntries = useMemo(() => {
    if (!focusRfp) return enrichedEntries;
    const targetKey = normalizeGlRfpKey(focusRfp.rfpKey);
    const targetBare = normalizeGlRfpKey(focusRfp.rfpNo) || extractBareRfpNo(focusRfp.rfpKey);
    const targetDev = (focusRfp.developer || '').trim().toUpperCase();

    return enrichedEntries.filter((e) => {
      const ek = normalizeGlRfpKey(e.rfpKey);
      if (targetKey && ek === targetKey) return true;
      const eBare = normalizeGlRfpKey(e.rfpNo) || extractBareRfpNo(e.rfpKey);
      if (targetBare && eBare === targetBare) {
        // If entry also carries a developer, require it to match targetDev
        if (!e.developer || !targetDev || e.developer.toUpperCase() === targetDev) {
          return true;
        }
      }
      return false;
    });
  }, [enrichedEntries, focusRfp]);

  const filteredEntries = useMemo(() => {
    const q = search.trim().toLowerCase();
    const fromIso = parseSheetDateToIso(dateFrom) || '';
    const toIso = parseSheetDateToIso(dateTo) || '';

    return scopedEntries.filter((e) => {
      if (!focusRfp && devFilter !== 'ALL' && e.developer !== devFilter) return false;
      if (statusFilter !== 'ALL' && e.record.glStatus !== statusFilter) return false;
      if (!focusRfp && scopeFilter !== 'all' && e.rfpStatus !== scopeFilter) return false;
      if (fromIso && e.effectiveDateIso && e.effectiveDateIso < fromIso) return false;
      if (fromIso && !e.effectiveDateIso) return false;
      if (toIso && e.effectiveDateIso && e.effectiveDateIso > toIso) return false;
      if (toIso && !e.effectiveDateIso) return false;

      if (!q) return true;
      return (
        e.rfpKey.toLowerCase().includes(q) ||
        e.developer.toLowerCase().includes(q) ||
        e.rfpNo.toLowerCase().includes(q) ||
        e.record.glStatus.toLowerCase().includes(q) ||
        (e.record.encodedBy || '').toLowerCase().includes(q) ||
        e.sourceFund.toLowerCase().includes(q) ||
        e.glDateIso.includes(q) ||
        e.dateCheckedIso.includes(q)
      );
    });
  }, [scopedEntries, focusRfp, search, devFilter, statusFilter, scopeFilter, dateFrom, dateTo]);

  const groupedByRfp = useMemo(() => {
    const map = new Map<
      string,
      {
        rfpKey: string;
        developer: string;
        rfpStatus: EnrichedGlEntry['rfpStatus'];
        rfpDate: string;
        rfpAmount: number | null;
        dateReplenished: string;
        sourceFund: string;
        latestDateIso: string;
        entries: EnrichedGlEntry[];
      }
    >();

    for (const e of filteredEntries) {
      const k = e.rfpKey.toLowerCase();
      const existing = map.get(k);
      if (!existing) {
        map.set(k, {
          rfpKey: e.rfpKey,
          developer: e.developer,
          rfpStatus: e.rfpStatus,
          rfpDate: e.rfpDate,
          rfpAmount: e.rfpAmount,
          dateReplenished: e.dateReplenished,
          sourceFund: e.sourceFund,
          latestDateIso: e.effectiveDateIso,
          entries: [e],
        });
      } else {
        existing.entries.push(e);
        if (e.effectiveDateIso > existing.latestDateIso) {
          existing.latestDateIso = e.effectiveDateIso;
        }
      }
    }

    const list = Array.from(map.values());
    list.forEach((g) => {
      // Chronological ascending inside each RFP's timeline
      g.entries.sort((a, b) => a.stageIndex - b.stageIndex);
    });
    return list.sort((a, b) =>
      (b.latestDateIso || '0000-00-00').localeCompare(a.latestDateIso || '0000-00-00')
    );
  }, [filteredEntries]);

  const summary = useMemo(() => {
    const uniqueRfps = new Set<string>();
    let pendingCount = 0;
    let replenishedCount = 0;
    let historicalCount = 0;
    let latestDate = '';

    for (const e of filteredEntries) {
      uniqueRfps.add(e.rfpKey.toLowerCase());
      if (e.rfpStatus === 'pending') pendingCount += 1;
      else if (e.rfpStatus === 'replenished') replenishedCount += 1;
      else historicalCount += 1;
      if (e.effectiveDateIso && e.effectiveDateIso > latestDate) {
        latestDate = e.effectiveDateIso;
      }
    }
    return {
      totalAll: scopedEntries.length,
      filteredCount: filteredEntries.length,
      uniqueRfpCount: uniqueRfps.size,
      pendingCount,
      replenishedCount,
      historicalCount,
      latestDate,
    };
  }, [scopedEntries.length, filteredEntries]);

  const hasActiveFilters = Boolean(
    search.trim() ||
      devFilter !== 'ALL' ||
      statusFilter !== 'ALL' ||
      scopeFilter !== 'all' ||
      dateFrom ||
      dateTo
  );

  const handleResetFilters = () => {
    setSearch('');
    setDevFilter('ALL');
    setStatusFilter('ALL');
    setScopeFilter('all');
    setDateFrom('');
    setDateTo('');
  };

  const handleExportCsv = () => {
    const headers = [
      'GL Date',
      'Date Checked',
      'RFP Key',
      'Developer',
      'RFP No',
      'Stage #',
      'GL Status',
      'Stage Days',
      'RFP Status',
      'RFP Date',
      'RFP Amount',
      'Date Replenished',
      'Source Fund',
      'Encoded By',
    ];
    const rows = filteredEntries.map((e) => [
      e.glDateIso || e.record.glDate || '',
      e.dateCheckedIso || e.record.dateChecked || '',
      e.rfpKey,
      e.developer,
      e.rfpNo,
      `${e.stageIndex}/${e.totalStagesForRfp}`,
      e.record.glStatus,
      e.stageDays !== null
        ? `${e.stageDays}d (${e.stageOrigin === 'rfp' ? 'from RFP' : 'from prev'})`
        : '',
      e.rfpStatus === 'replenished'
        ? 'Replenished'
        : e.rfpStatus === 'pending'
        ? 'For Replenishment'
        : 'Historical / Archive',
      e.rfpDate || '',
      e.rfpAmount !== null ? e.rfpAmount.toFixed(2) : '',
      e.dateReplenished || '',
      e.sourceFund || '',
      e.record.encodedBy || '',
    ]);
    const filePrefix = focusRfp
      ? `GL_History_${focusRfp.rfpKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`
      : 'Historical_GL_Entries';
    exportRowsToCsv(`${filePrefix}_${getTodayIsoDate()}.csv`, headers, rows);
  };

  if (!open) return null;

  const renderStatusPill = (status: EnrichedGlEntry['rfpStatus'], dateReplenished?: string) => {
    if (status === 'replenished') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">
          <CheckCircle2 className="h-3 w-3" />
          Replenished{dateReplenished ? ` · ${formatDisplayDate(dateReplenished)}` : ''}
        </span>
      );
    }
    if (status === 'pending') {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">
          <Clock className="h-3 w-3" />
          For Replenishment
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-slate-200/80 px-2 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
        <History className="h-3 w-3" />
        Historical / Imported
      </span>
    );
  };

  if (mobileView) {
    return (
      <div
        className={`fixed inset-0 z-50 flex justify-center bg-slate-950/70 backdrop-blur-[2px] ${
          mobilePreviewFrame ? 'items-center p-3' : 'items-end p-0'
        }`}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div
          className={`flex w-full flex-col overflow-hidden border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900 ${
            mobilePreviewFrame
              ? 'h-[82vh] max-w-[420px] rounded-2xl'
              : 'h-[92dvh] rounded-t-2xl border-x-0 border-b-0'
          }`}
        >
          {/* Drag pill */}
          <div className="flex justify-center pt-2 pb-1">
            <div className="h-1 w-10 rounded-full bg-slate-300 dark:bg-slate-600" aria-hidden="true" />
          </div>

          {/* Mobile Header */}
          <div className="flex items-start justify-between gap-2 border-b border-slate-200 px-3.5 pt-1 pb-2.5 dark:border-slate-800">
            <div className="flex min-w-0 items-start gap-2.5">
              <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
                <History className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <h3 className="truncate text-sm font-bold text-slate-900 dark:text-white">
                  {focusRfp ? `GL History · ${focusRfp.rfpKey}` : 'Historical GL Entries'}
                </h3>
                <p className="truncate text-[11px] text-slate-500">
                  {focusRfp ? (
                    <>
                      {focusRfp.rfpDate ? `RFP ${formatDisplayDate(focusRfp.rfpDate)}` : 'GL Milestones'}
                      {typeof focusRfp.totalAmount === 'number'
                        ? ` · ${formatPesoDisplay(focusRfp.totalAmount)}`
                        : ''}
                    </>
                  ) : (
                    'All logged & imported GL milestones'
                  )}
                </p>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {focusRfp && onClearFocusRfp && (
                <button
                  type="button"
                  onClick={onClearFocusRfp}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 text-[11px] font-semibold text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                >
                  <Layers className="h-3 w-3" />
                  All ({enrichedEntries.length})
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                aria-label="Close Historical GL Entries"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {/* Compact 3-Stat KPI Strip */}
          <div className="grid grid-cols-3 gap-1.5 border-b border-slate-200 bg-slate-50/80 px-3 py-2 dark:border-slate-800 dark:bg-slate-950/40">
            <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-[9.5px] font-semibold uppercase text-slate-500">Entries</div>
              <div className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                {summary.filteredCount}
                <span className="font-sans text-[10px] font-normal text-slate-400">/{summary.totalAll}</span>
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-[9.5px] font-semibold uppercase text-slate-500">RFPs</div>
              <div className="font-mono text-xs font-bold text-indigo-700 dark:text-indigo-300">
                {summary.uniqueRfpCount}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-[9.5px] font-semibold uppercase text-slate-500">Latest GL</div>
              <div className="truncate font-mono text-[11px] font-bold text-slate-900 dark:text-white">
                {summary.latestDate ? formatDisplayDate(summary.latestDate) : '—'}
              </div>
            </div>
          </div>

          {/* Mobile Stacked Filters */}
          <div className="space-y-2 border-b border-slate-200 bg-white px-3 py-2.5 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search RFP, status, PIC, fund…"
                  className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-8 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    aria-label="Clear search"
                    title="Clear search"
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 text-xs font-medium text-slate-600 dark:border-slate-700 dark:text-slate-300"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className={`grid gap-1.5 ${focusRfp ? 'grid-cols-1' : 'grid-cols-2'}`}>
              {!focusRfp && (
                <select
                  value={devFilter}
                  onChange={(e) => setDevFilter(e.target.value)}
                  className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <option value="ALL">All Developers</option>
                  {developerOptions.map((d) => (
                    <option key={d} value={d}>
                      {d}
                    </option>
                  ))}
                </select>
              )}
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="ALL">All GL Statuses</option>
                {statusOptions.map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </div>

            {!focusRfp && (
              <div className="flex items-center gap-1.5">
                <select
                  value={scopeFilter}
                  onChange={(e) => setScopeFilter(e.target.value as HistoryScope)}
                  className="h-9 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <option value="all">All Scopes</option>
                  <option value="pending">Pending RFPs</option>
                  <option value="replenished">Replenished</option>
                  <option value="historical">Archived</option>
                </select>
                <div className="inline-flex h-9 shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setViewMode('chronological')}
                    className={`rounded-md px-2 font-semibold ${
                      viewMode === 'chronological'
                        ? 'bg-white text-indigo-700 shadow-2xs dark:bg-slate-700 dark:text-indigo-200'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    List
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('grouped')}
                    className={`rounded-md px-2 font-semibold ${
                      viewMode === 'grouped'
                        ? 'bg-white text-indigo-700 shadow-2xs dark:bg-slate-700 dark:text-indigo-200'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    By RFP
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Mobile Card Body */}
          <div className="min-h-0 flex-1 overflow-y-auto bg-slate-50/60 p-3 dark:bg-slate-950/40">
            {filteredEntries.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center px-4 py-10 text-center">
                <History className="h-8 w-8 text-slate-300 dark:text-slate-700" />
                <p className="mt-2 text-xs font-semibold text-slate-700 dark:text-slate-300">
                  {enrichedEntries.length === 0
                    ? 'No GL_Tracker entries recorded yet.'
                    : 'No GL entries match your filters.'}
                </p>
              </div>
            ) : viewMode === 'chronological' ? (
              <div className="space-y-2.5">
                {filteredEntries.map((e) => (
                  <div
                    key={e.key}
                    className="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                            {e.rfpKey}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400">
                            #{e.stageIndex}/{e.totalStagesForRfp}
                          </span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                          {e.rfpAmount !== null && (
                            <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                              {formatPesoDisplay(e.rfpAmount)}
                            </span>
                          )}
                          {e.sourceFund && (
                            <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.2 text-[10px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                              {e.sourceFund}
                            </span>
                          )}
                        </div>
                      </div>
                      {renderStatusPill(e.rfpStatus, e.dateReplenished)}
                    </div>

                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="inline-block rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                        {e.record.glStatus}
                      </span>
                      {e.stageDays !== null && (
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                            e.stageDays >= 5
                              ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {e.stageDays >= 0 ? `+${e.stageDays}d` : `${e.stageDays}d`} from{' '}
                          {e.stageOrigin === 'rfp' ? 'RFP' : 'prev'}
                        </span>
                      )}
                    </div>

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 border-t border-slate-100 pt-1.5 text-[10.5px] text-slate-500 dark:border-slate-800">
                      <span>
                        GL:{' '}
                        <strong className="font-mono text-slate-700 dark:text-slate-300">
                          {e.glDateIso ? formatDisplayDate(e.glDateIso) : e.record.glDate || '—'}
                        </strong>
                        {' · '}Chk:{' '}
                        <span className="font-mono">
                          {e.dateCheckedIso ? formatDisplayDate(e.dateCheckedIso) : e.record.dateChecked || '—'}
                        </span>
                      </span>
                      {e.record.encodedBy && <span className="truncate">by {e.record.encodedBy}</span>}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-2.5">
                {groupedByRfp.map((grp) => (
                  <div
                    key={grp.rfpKey}
                    className="rounded-xl border border-slate-200 bg-white p-3 shadow-2xs dark:border-slate-800 dark:bg-slate-900"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-1.5 border-b border-slate-100 pb-2 dark:border-slate-800">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                            {grp.rfpKey}
                          </span>
                          {grp.sourceFund && (
                            <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.2 text-[10px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                              {grp.sourceFund}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[10.5px] text-slate-500">
                          {grp.rfpDate ? `RFP ${formatDisplayDate(grp.rfpDate)}` : 'Archived'}
                          {grp.rfpAmount !== null ? ` · ${formatPesoDisplay(grp.rfpAmount)}` : ''}
                        </div>
                      </div>
                      {renderStatusPill(grp.rfpStatus, grp.dateReplenished)}
                    </div>

                    <ol className="mt-2.5 space-y-2 border-l-2 border-indigo-200 pl-2.5 dark:border-indigo-800">
                      {grp.entries.map((e) => (
                        <li key={e.key} className="text-xs">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {e.record.glStatus}
                            </span>
                            {e.stageDays !== null && (
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                  e.stageDays >= 5
                                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                }`}
                              >
                                {e.stageDays >= 0 ? `+${e.stageDays}d` : `${e.stageDays}d`}
                              </span>
                            )}
                          </div>
                          <div className="text-[10.5px] text-slate-500">
                            GL: {e.glDateIso ? formatDisplayDate(e.glDateIso) : e.record.glDate || '—'} · Chk:{' '}
                            {e.dateCheckedIso ? formatDisplayDate(e.dateCheckedIso) : e.record.dateChecked || '—'}
                            {e.record.encodedBy ? ` · ${e.record.encodedBy}` : ''}
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Sticky Footer */}
          <div className="border-t border-slate-200 bg-white px-3.5 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:border-slate-800 dark:bg-slate-900">
            <button
              type="button"
              onClick={onClose}
              className="h-10 w-full rounded-xl bg-slate-900 text-xs font-bold text-white dark:bg-slate-700"
            >
              Close GL History
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5 dark:border-slate-800">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
              <History className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                {focusRfp ? `GL History — ${focusRfp.rfpKey}` : 'Historical GL Entries'}
              </h3>
              <p className="text-xs text-slate-500">
                {focusRfp ? (
                  <>
                    Showing all GL milestones for <strong className="font-mono">{focusRfp.rfpKey}</strong>
                    {focusRfp.rfpDate ? ` · RFP Date: ${formatDisplayDate(focusRfp.rfpDate)}` : ''}
                    {typeof focusRfp.totalAmount === 'number'
                      ? ` · ${formatPesoDisplay(focusRfp.totalAmount)}`
                      : ''}
                  </>
                ) : (
                  'Complete audit log of all logged & imported GL milestones across pending, replenished, and archived RFPs'
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {focusRfp && onClearFocusRfp && (
              <button
                type="button"
                onClick={onClearFocusRfp}
                className="inline-flex items-center gap-1.5 rounded-md border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
              >
                <Layers className="h-3.5 w-3.5" />
                View All RFPs ({enrichedEntries.length})
              </button>
            )}
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredEntries.length === 0}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              Export CSV ({filteredEntries.length})
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Close Historical GL Entries"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 gap-2.5 border-b border-slate-200 bg-slate-50/70 px-5 py-3 sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
              GL Entries Shown
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-slate-900 dark:text-white">
              {summary.filteredCount}{' '}
              <span className="font-sans text-[11px] font-normal text-slate-500">
                of {summary.totalAll}
              </span>
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
              Unique RFPs Tracked
            </div>
            <div className="mt-0.5 font-mono text-base font-bold text-indigo-700 dark:text-indigo-300">
              {summary.uniqueRfpCount}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
              Status Breakdown
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10.5px] font-semibold">
              <span className="rounded bg-amber-100 px-1.5 py-0.5 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                {summary.pendingCount} Pending
              </span>
              <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                {summary.replenishedCount} Replenished
              </span>
              {summary.historicalCount > 0 && (
                <span className="rounded bg-slate-200/80 px-1.5 py-0.5 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                  {summary.historicalCount} Archived
                </span>
              )}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 dark:border-slate-800 dark:bg-slate-900">
            <div className="text-[10.5px] font-semibold uppercase tracking-wide text-slate-500">
              Latest GL Milestone
            </div>
            <div className="mt-0.5 font-mono text-sm font-bold text-slate-900 dark:text-white">
              {summary.latestDate ? formatDisplayDate(summary.latestDate) : '—'}
            </div>
          </div>
        </div>

        {/* Filter & View Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-5 py-2.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search RFP Key, status, PIC, fund…"
                className="w-56 rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  title="Clear search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {!focusRfp && (
              <select
                value={devFilter}
                onChange={(e) => setDevFilter(e.target.value)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="ALL">All Developers</option>
                {developerOptions.map((d) => (
                  <option key={d} value={d}>
                    {d}
                  </option>
                ))}
              </select>
            )}

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="max-w-[200px] rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All GL Statuses</option>
              {statusOptions.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>

            {!focusRfp && (
              <select
                value={scopeFilter}
                onChange={(e) => setScopeFilter(e.target.value as HistoryScope)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="all">All RFP Scopes</option>
                <option value="pending">Pending RFPs Only</option>
                <option value="replenished">Replenished RFPs Only</option>
                <option value="historical">Historical / Unlinked Only</option>
              </select>
            )}

            <div className="inline-flex items-center gap-1.5 text-xs text-slate-500">
              <span>From:</span>
              <NumericDateInput
                value={dateFrom}
                onChange={setDateFrom}
                className="w-36 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
              <span>To:</span>
              <NumericDateInput
                value={dateTo}
                onChange={setDateTo}
                className="w-36 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>

            {hasActiveFilters && (
              <button
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                <RotateCcw className="h-3 w-3" /> Reset
              </button>
            )}
          </div>

          {!focusRfp && (
            <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
              <button
                type="button"
                onClick={() => setViewMode('chronological')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-semibold ${
                  viewMode === 'chronological'
                    ? 'bg-white text-indigo-700 shadow-2xs dark:bg-slate-700 dark:text-indigo-200'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <List className="h-3 w-3" /> Chronological
              </button>
              <button
                type="button"
                onClick={() => setViewMode('grouped')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 font-semibold ${
                  viewMode === 'grouped'
                    ? 'bg-white text-indigo-700 shadow-2xs dark:bg-slate-700 dark:text-indigo-200'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                <Layers className="h-3 w-3" /> Grouped by RFP ({groupedByRfp.length})
              </button>
            </div>
          )}
        </div>

        {/* Scrollable Content Body */}
        <div className="min-h-0 flex-1 overflow-auto">
          {filteredEntries.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 py-12 text-center">
              <History className="h-8 w-8 text-slate-300 dark:text-slate-700" />
              <p className="mt-2 text-sm font-semibold text-slate-700 dark:text-slate-300">
                {enrichedEntries.length === 0
                  ? 'No GL_Tracker entries recorded yet.'
                  : 'No historical GL entries match the current filters.'}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {enrichedEntries.length === 0
                  ? 'Log a GL update on any RFP in Fund Liquidation & GL Tracker, or import historical logs from PRF Schedule.'
                  : 'Try clearing the search query or widening the date range.'}
              </p>
            </div>
          ) : viewMode === 'chronological' ? (
            <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
              <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 text-left">GL Date</th>
                  <th className="px-3 py-2.5 text-left">Date Checked</th>
                  <th className="px-3 py-2.5 text-left">RFP Key &amp; Source Fund</th>
                  <th className="px-3 py-2.5 text-left">GL Accounting Status</th>
                  <th className="px-3 py-2.5 text-left">Stage Δ</th>
                  <th className="px-3 py-2.5 text-left">RFP Context</th>
                  <th className="px-4 py-2.5 text-left">Logged By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 bg-white dark:divide-slate-800 dark:bg-slate-900">
                {filteredEntries.map((e) => (
                  <tr key={e.key} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-4 py-2.5 font-mono font-semibold whitespace-nowrap text-slate-900 dark:text-white">
                      {e.glDateIso ? formatDisplayDate(e.glDateIso) : e.record.glDate || '—'}
                    </td>
                    <td className="px-3 py-2.5 font-mono whitespace-nowrap text-slate-600 dark:text-slate-400">
                      {e.dateCheckedIso
                        ? formatDisplayDate(e.dateCheckedIso)
                        : e.record.dateChecked || '—'}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="font-mono font-bold text-slate-900 dark:text-white">
                        {e.rfpKey}
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[10.5px] text-slate-500">
                        {e.developer && <span>{e.developer}</span>}
                        {e.rfpAmount !== null && (
                          <span className="font-mono font-semibold text-slate-700 dark:text-slate-300">
                            · {formatPesoDisplay(e.rfpAmount)}
                          </span>
                        )}
                        {e.sourceFund && (
                          <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.2 text-[10px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                            {e.sourceFund}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-block rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                          {e.record.glStatus}
                        </span>
                        <span className="font-mono text-[10px] text-slate-400">
                          #{e.stageIndex}/{e.totalStagesForRfp}
                        </span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      {e.stageDays !== null ? (
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                            e.stageDays >= 5
                              ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                              : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                          }`}
                        >
                          {e.stageDays >= 0 ? `+${e.stageDays}d` : `${e.stageDays}d`} from{' '}
                          {e.stageOrigin === 'rfp' ? 'RFP' : 'prev'}
                        </span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      {renderStatusPill(e.rfpStatus, e.dateReplenished)}
                    </td>
                    <td className="px-4 py-2.5 text-slate-600 dark:text-slate-300">
                      {e.record.encodedBy || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="divide-y divide-slate-200 p-4 dark:divide-slate-800">
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {groupedByRfp.map((grp) => (
                  <div
                    key={grp.rfpKey}
                    className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-2xs dark:border-slate-800 dark:bg-slate-900/80"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2 border-b border-slate-100 pb-2.5 dark:border-slate-800">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                            {grp.rfpKey}
                          </span>
                          {grp.sourceFund && (
                            <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.2 text-[10px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                              {grp.sourceFund}
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {grp.rfpDate ? `RFP Date: ${formatDisplayDate(grp.rfpDate)}` : 'Archived RFP'}
                          {grp.rfpAmount !== null ? ` · ${formatPesoDisplay(grp.rfpAmount)}` : ''}
                          {` · ${grp.entries.length} milestone${grp.entries.length === 1 ? '' : 's'}`}
                        </div>
                      </div>
                      {renderStatusPill(grp.rfpStatus, grp.dateReplenished)}
                    </div>

                    <ol className="mt-3 space-y-2 border-l-2 border-indigo-200 pl-3 dark:border-indigo-800">
                      {grp.entries.map((e) => (
                        <li key={e.key} className="text-xs">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-slate-900 dark:text-white">
                              {e.record.glStatus}
                            </span>
                            {e.stageDays !== null && (
                              <span
                                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                  e.stageDays >= 5
                                    ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                                    : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                }`}
                              >
                                {e.stageDays >= 0 ? `+${e.stageDays}d` : `${e.stageDays}d`} from{' '}
                                {e.stageOrigin === 'rfp' ? 'RFP' : 'prev'}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            GL Date: {e.glDateIso ? formatDisplayDate(e.glDateIso) : e.record.glDate || '—'} ·
                            Checked:{' '}
                            {e.dateCheckedIso
                              ? formatDisplayDate(e.dateCheckedIso)
                              : e.record.dateChecked || '—'}
                            {e.record.encodedBy ? ` · by ${e.record.encodedBy}` : ''}
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
