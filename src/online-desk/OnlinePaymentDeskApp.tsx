import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  ExternalLink,
  Eye,
  Landmark,
  Layers,
  Lock,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Sun,
  X,
} from 'lucide-react';
import {
  GL_STATUS_PRESETS,
  GlTrackerRecord,
  OnlineDeskWorkspaceData,
  OnlinePaymentRecord,
  RfpBatchGroup,
  SOURCE_FUND_PRESETS,
} from '../types/billing';
import { getInitialDatabaseConfig } from '../services/sheetsDatabase';
import {
  fetchOnlineDeskWorkspace,
  submitDeskLogGlStatus,
  submitDeskMarkPaidOnline,
  submitDeskTagReplenished,
} from '../services/onlineDeskService';
import {
  formatPesoDisplay,
  isMovedToChequeStatus,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseMoneyNumber,
  parseSheetDateToIso,
} from '../services/billingService';
import {
  exportRowsToCsv,
  formatDisplayDate,
  getTodayIsoDate,
  isUrgentDueDate,
} from '../utils/billingUi';
import { NumericDateInput } from '../components/NumericDateInput';
import { PortalLogo } from '../components/PortalLogo';
import { ScannedBillViewer } from '../components/ScannedBillViewer';

type DeskTab = 'to_pay' | 'for_rfp' | 'liquidation_gl';

function daysBetweenIso(fromIso: string, toIso: string): number | null {
  const a = parseSheetDateToIso(fromIso);
  const b = parseSheetDateToIso(toIso);
  if (!a || !b) return null;
  const da = new Date(`${a}T00:00:00`);
  const db = new Date(`${b}T00:00:00`);
  if (Number.isNaN(da.getTime()) || Number.isNaN(db.getTime())) return null;
  return Math.round((db.getTime() - da.getTime()) / 86400000);
}

function isRowPaidOnline(row: OnlinePaymentRecord): boolean {
  if (isMovedToChequeStatus(row.status)) return false;
  if (row.paymentDate && row.paymentDate.trim() !== '') return true;
  return /^paid/i.test((row.status || '').trim());
}

function isRowQueuedToPay(row: OnlinePaymentRecord): boolean {
  if (isMovedToChequeStatus(row.status)) return false;
  if (/rfp created|cancel|paid/i.test(row.status || '')) return false;
  if (row.paymentDate && row.paymentDate.trim() !== '') return false;
  return true;
}

function getEffectivePaidPrincipal(row: OnlinePaymentRecord): number {
  const actual = parseMoneyNumber(row.actualAmountPaid || '');
  if (actual !== null && actual > 0) return actual;
  return parseMoneyNumber(row.totalDue) ?? 0;
}

function resolveRowSourceFund(row: OnlinePaymentRecord): string {
  if (row.sourceFund && row.sourceFund.trim()) return row.sourceFund.trim();
  const cs = (row.channelSourceFund || '').trim();
  if (!cs) return '';
  for (const preset of SOURCE_FUND_PRESETS) {
    if (cs.toLowerCase().includes(preset.toLowerCase())) return preset;
  }
  return cs;
}

interface NestedGroup<T> {
  primaryKey: string;
  primaryLabel: string;
  primaryTotal: number;
  primaryCount: number;
  subGroups: Array<{
    payeeKey: string;
    payeeLabel: string;
    subtotal: number;
    rows: T[];
  }>;
}

export function OnlinePaymentDeskApp() {
  const [token] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('k') || params.get('token') || '').trim();
  });

  const [appsScriptUrl] = useState<string>(() => getInitialDatabaseConfig().appsScriptUrl);
  const [darkMode, setDarkMode] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false
  );

  const [data, setData] = useState<OnlineDeskWorkspaceData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

  const [activeTab, setActiveTab] = useState<DeskTab>('to_pay');
  const [search, setSearch] = useState('');
  const [devFilter, setDevFilter] = useState('ALL');
  const [sourceFundFilter, setSourceFundFilter] = useState('ALL');

  // Grouping toggles
  const [toPayGroupMode, setToPayGroupMode] = useState<'due_payee' | 'flat'>('due_payee');
  const [forRfpGroupMode, setForRfpGroupMode] = useState<'paid_payee' | 'flat'>('paid_payee');

  // Tab 1: Selection & Mark Paid Modal
  const [selectedRowIndices, setSelectedRowIndices] = useState<Set<number>>(new Set());
  const [markPaidRows, setMarkPaidRows] = useState<OnlinePaymentRecord[] | null>(null);
  const [actualAmountsByRow, setActualAmountsByRow] = useState<Record<number, string>>({});
  const [payDate, setPayDate] = useState<string>(getTodayIsoDate());
  const [txFee, setTxFee] = useState<string>('');
  const [transferFee, setTransferFee] = useState<string>('');
  const [sourceFundPreset, setSourceFundPreset] = useState<string>(SOURCE_FUND_PRESETS[0]);
  const [sourceFundCustom, setSourceFundCustom] = useState<string>('');
  const [channelText, setChannelText] = useState<string>('GCash');
  const [paymentRef, setPaymentRef] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  // Split SOA Details + Attachment Viewer Modal
  const [inspectRow, setInspectRow] = useState<OnlinePaymentRecord | null>(null);

  // Tab 3: Liquidation & GL_Tracker (incl. multi-select batch tag)
  const [liqStatusFilter, setLiqStatusFilter] = useState<'pending' | 'replenished' | 'all'>('pending');
  const [selectedRfpKeys, setSelectedRfpKeys] = useState<Set<string>>(new Set());
  const [expandedRfpKey, setExpandedRfpKey] = useState<string | null>(null);
  const [glModalGroup, setGlModalGroup] = useState<RfpBatchGroup | null>(null);
  const [glDateChecked, setGlDateChecked] = useState<string>(getTodayIsoDate());
  const [glMilestoneDate, setGlMilestoneDate] = useState<string>(getTodayIsoDate());
  const [glStatusPreset, setGlStatusPreset] = useState<string>(GL_STATUS_PRESETS[0]);
  const [glStatusCustom, setGlStatusCustom] = useState<string>('');

  const [repModalGroups, setRepModalGroups] = useState<RfpBatchGroup[] | null>(null);
  const [repDateReceived, setRepDateReceived] = useState<string>(getTodayIsoDate());
  const [repRemarks, setRepRemarks] = useState<string>('');

  const todayIso = getTodayIsoDate();

  const toggleDarkMode = () => {
    const next = !darkMode;
    setDarkMode(next);
    document.documentElement.classList.toggle('dark', next);
    try {
      window.localStorage.setItem('ubpp_theme', next ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  };

  const loadWorkspace = useCallback(async () => {
    if (!token) {
      setError(
        'Missing Online Payment Desk access link token (?k=...). Please open the private bookmark link provided by your Administrator.'
      );
      setLoading(false);
      return;
    }
    if (!appsScriptUrl) {
      setError('Apps Script bridge URL is not configured in this build.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const ws = await fetchOnlineDeskWorkspace(appsScriptUrl, token);
      setData(ws);
      setSelectedRowIndices(new Set());
      setSelectedRfpKeys(new Set());
      if (ws.pic.roleScope === 'liquidation_gl') {
        setActiveTab((prev) => (prev === 'to_pay' ? 'liquidation_gl' : prev));
      } else if (ws.pic.roleScope === 'online_payer') {
        setActiveTab((prev) => (prev === 'liquidation_gl' ? 'to_pay' : prev));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Online Payment Desk.');
    } finally {
      setLoading(false);
    }
  }, [appsScriptUrl, token]);

  useEffect(() => {
    void loadWorkspace();
  }, [loadWorkspace]);

  const canTab1 = data ? data.pic.roleScope === 'online_payer' || data.pic.roleScope === 'all' : false;
  const canTab3 = data ? data.pic.roleScope === 'liquidation_gl' || data.pic.roleScope === 'all' : false;

  // Derived Tab 1 rows (Queued Online, not paid, not in active RFP)
  const toPayRows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.onlinePaymentRows
      .filter((r) => {
        if (!isRowQueuedToPay(r)) return false;
        if (r.soaId && data.activeRfpSoaIds.has(r.soaId.toLowerCase())) return false;
        if (devFilter !== 'ALL' && (r.developer || '').toUpperCase() !== devFilter) return false;
        if (!q) return true;
        return (
          r.accountNo.toLowerCase().includes(q) ||
          r.payee.toLowerCase().includes(q) ||
          r.developer.toLowerCase().includes(q) ||
          r.month.toLowerCase().includes(q) ||
          r.soaId.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const d = (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99');
        if (d !== 0) return d;
        return (a.payee || '').localeCompare(b.payee || '');
      });
  }, [data, search, devFilter]);

  // Nested grouping for Tab 1: Due Date -> Payee
  const toPayNestedGroups = useMemo<NestedGroup<OnlinePaymentRecord>[]>(() => {
    const byDue = new Map<string, Map<string, OnlinePaymentRecord[]>>();
    for (const r of toPayRows) {
      const dueKey = r.dueDate || 'NO_DUE_DATE';
      const payeeKey = (r.payee || 'Unassigned Payee').trim();
      if (!byDue.has(dueKey)) byDue.set(dueKey, new Map());
      const pMap = byDue.get(dueKey)!;
      const list = pMap.get(payeeKey) || [];
      list.push(r);
      pMap.set(payeeKey, list);
    }
    return Array.from(byDue.entries())
      .sort(([a], [b]) => (a === 'NO_DUE_DATE' ? '9999-99-99' : a).localeCompare(b === 'NO_DUE_DATE' ? '9999-99-99' : b))
      .map(([dueKey, pMap]) => {
        const subGroups = Array.from(pMap.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([payeeLabel, rows]) => ({
            payeeKey: `${dueKey}|${payeeLabel}`,
            payeeLabel,
            subtotal: rows.reduce((s, x) => s + (parseMoneyNumber(x.totalDue) ?? 0), 0),
            rows,
          }));
        return {
          primaryKey: dueKey,
          primaryLabel: dueKey === 'NO_DUE_DATE' ? 'No Due Date' : formatDisplayDate(dueKey),
          primaryTotal: subGroups.reduce((s, g) => s + g.subtotal, 0),
          primaryCount: subGroups.reduce((s, g) => s + g.rows.length, 0),
          subGroups,
        };
      });
  }, [toPayRows]);

  // Derived Tab 2 rows (For RFP — Paid Online, NOT in active RFP)
  const forRfpRows = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.onlinePaymentRows
      .filter((r) => {
        if (!isRowPaidOnline(r)) return false;
        if (/rfp created/i.test(r.status || '')) return false;
        if (r.soaId && data.activeRfpSoaIds.has(r.soaId.toLowerCase())) return false;
        if (devFilter !== 'ALL' && (r.developer || '').toUpperCase() !== devFilter) return false;
        const sf = resolveRowSourceFund(r);
        if (sourceFundFilter !== 'ALL' && sf.toLowerCase() !== sourceFundFilter.toLowerCase()) return false;
        if (!q) return true;
        return (
          r.accountNo.toLowerCase().includes(q) ||
          r.payee.toLowerCase().includes(q) ||
          r.developer.toLowerCase().includes(q) ||
          r.month.toLowerCase().includes(q) ||
          sf.toLowerCase().includes(q) ||
          (r.paidBy || '').toLowerCase().includes(q) ||
          (r.channelSourceFund || '').toLowerCase().includes(q)
        );
      })
      .sort((a, b) => {
        const d = (a.paymentDate || '9999-99-99').localeCompare(b.paymentDate || '9999-99-99');
        if (d !== 0) return d;
        return (a.payee || '').localeCompare(b.payee || '');
      });
  }, [data, search, devFilter, sourceFundFilter]);

  // Nested grouping for Tab 2: Date Paid -> Payee
  const forRfpNestedGroups = useMemo<NestedGroup<OnlinePaymentRecord>[]>(() => {
    const byPaid = new Map<string, Map<string, OnlinePaymentRecord[]>>();
    for (const r of forRfpRows) {
      const paidKey = r.paymentDate || 'NO_PAID_DATE';
      const payeeKey = (r.payee || 'Unassigned Payee').trim();
      if (!byPaid.has(paidKey)) byPaid.set(paidKey, new Map());
      const pMap = byPaid.get(paidKey)!;
      const list = pMap.get(payeeKey) || [];
      list.push(r);
      pMap.set(payeeKey, list);
    }
    return Array.from(byPaid.entries())
      .sort(([a], [b]) => (a === 'NO_PAID_DATE' ? '9999-99-99' : a).localeCompare(b === 'NO_PAID_DATE' ? '9999-99-99' : b))
      .map(([paidKey, pMap]) => {
        const subGroups = Array.from(pMap.entries())
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([payeeLabel, rows]) => ({
            payeeKey: `${paidKey}|${payeeLabel}`,
            payeeLabel,
            subtotal: rows.reduce(
              (s, x) =>
                s +
                getEffectivePaidPrincipal(x) +
                (parseMoneyNumber(x.transactionFee) ?? 0) +
                (parseMoneyNumber(x.transferFee) ?? 0),
              0
            ),
            rows,
          }));
        return {
          primaryKey: paidKey,
          primaryLabel: paidKey === 'NO_PAID_DATE' ? 'No Date Paid' : formatDisplayDate(paidKey),
          primaryTotal: subGroups.reduce((s, g) => s + g.subtotal, 0),
          primaryCount: subGroups.reduce((s, g) => s + g.rows.length, 0),
          subGroups,
        };
      });
  }, [forRfpRows]);

  // Index Online_Replenishment & GL_Tracker by rfpKey
  const replenishmentByKey = useMemo(() => {
    const m = new Map<string, OnlineDeskWorkspaceData['onlineReplenishmentRows'][number]>();
    for (const r of data?.onlineReplenishmentRows || []) {
      m.set(r.rfpKey.trim().toLowerCase(), r);
    }
    return m;
  }, [data]);

  // Resolve Source Fund under the hood for every Online RFP from its linked Online_Payment rows or Online_Replenishment
  const rfpSourceFundMap = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    if (!data) return out;
    const opBySoaId = new Map<string, OnlinePaymentRecord>();
    const opByHelper = new Map<string, OnlinePaymentRecord>();
    for (const op of data.onlinePaymentRows || []) {
      if (op.soaId) opBySoaId.set(op.soaId.trim().toLowerCase(), op);
      const hk = `${normalizeMonthName(op.month).toLowerCase()}_${normalizeYearValue(op.year)}_${normalizeAccountKey(op.accountNo)}`;
      if (!opByHelper.has(hk)) opByHelper.set(hk, op);
    }

    for (const g of data.onlineRfpGroups || []) {
      const rep = replenishmentByKey.get(g.groupKey.toLowerCase());
      if (rep?.sourceFund && rep.sourceFund.trim()) {
        out[g.groupKey.toLowerCase()] = rep.sourceFund.trim();
        continue;
      }
      const funds = new Set<string>();
      for (const r of g.rows) {
        const byId = r.requestId ? opBySoaId.get(r.requestId.trim().toLowerCase()) : undefined;
        const hk = `${normalizeMonthName(r.month).toLowerCase()}_${normalizeYearValue(r.year)}_${normalizeAccountKey(r.accountNo)}`;
        const matchedOp = byId || opByHelper.get(hk);
        if (matchedOp) {
          const sf = resolveRowSourceFund(matchedOp);
          if (sf) funds.add(sf);
        }
      }
      if (funds.size > 0) {
        out[g.groupKey.toLowerCase()] = Array.from(funds).join(' / ');
      }
    }
    return out;
  }, [data, replenishmentByKey]);

  const glTimelineByKey = useMemo(() => {
    const m = new Map<string, GlTrackerRecord[]>();
    for (const g of data?.glTrackerRows || []) {
      const k = g.rfpKey.trim().toLowerCase();
      if (!k) continue;
      const list = m.get(k) || [];
      list.push(g);
      m.set(k, list);
    }
    for (const [, list] of m.entries()) {
      list.sort((a, b) => {
        const da = parseSheetDateToIso(a.glDate) || parseSheetDateToIso(a.dateChecked) || '';
        const db = parseSheetDateToIso(b.glDate) || parseSheetDateToIso(b.dateChecked) || '';
        if (da !== db) return da.localeCompare(db);
        return (a.rowIndex || 0) - (b.rowIndex || 0);
      });
    }
    return m;
  }, [data]);

  // Derived Tab 3 RFPs + Exposure & Aging Buckets
  const tab3Metrics = useMemo(() => {
    const paidNoRfpTotal = forRfpRows.reduce(
      (sum, r) =>
        sum +
        getEffectivePaidPrincipal(r) +
        (parseMoneyNumber(r.transactionFee) ?? 0) +
        (parseMoneyNumber(r.transferFee) ?? 0),
      0
    );
    let rfpAwaitingTotal = 0;
    let rfpAwaitingCount = 0;
    const buckets = {
      d0_3: { count: 0, amount: 0 },
      d4_7: { count: 0, amount: 0 },
      d8_14: { count: 0, amount: 0 },
      d15p: { count: 0, amount: 0 },
    };

    for (const g of data?.onlineRfpGroups || []) {
      const rep = replenishmentByKey.get(g.groupKey.toLowerCase());
      const isReplenished = Boolean(rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus)));
      if (!isReplenished) {
        rfpAwaitingTotal += g.totalAmount;
        rfpAwaitingCount += 1;
        const age = daysBetweenIso(g.rfpDate, todayIso) ?? 0;
        if (age <= 3) {
          buckets.d0_3.count += 1;
          buckets.d0_3.amount += g.totalAmount;
        } else if (age <= 7) {
          buckets.d4_7.count += 1;
          buckets.d4_7.amount += g.totalAmount;
        } else if (age <= 14) {
          buckets.d8_14.count += 1;
          buckets.d8_14.amount += g.totalAmount;
        } else {
          buckets.d15p.count += 1;
          buckets.d15p.amount += g.totalAmount;
        }
      }
    }

    return {
      paidNoRfpTotal,
      rfpAwaitingTotal,
      rfpAwaitingCount,
      totalExposure: paidNoRfpTotal + rfpAwaitingTotal,
      buckets,
    };
  }, [forRfpRows, data, replenishmentByKey, todayIso]);

  const filteredRfpGroups = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.onlineRfpGroups.filter((g) => {
      const rep = replenishmentByKey.get(g.groupKey.toLowerCase());
      const isReplenished = Boolean(rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus)));
      if (liqStatusFilter === 'pending' && isReplenished) return false;
      if (liqStatusFilter === 'replenished' && !isReplenished) return false;
      if (devFilter !== 'ALL' && g.developer.toUpperCase() !== devFilter) return false;
      const sf = rfpSourceFundMap[g.groupKey.toLowerCase()] || '';
      if (sourceFundFilter !== 'ALL' && !sf.toLowerCase().includes(sourceFundFilter.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      const glList = glTimelineByKey.get(g.groupKey.toLowerCase()) || [];
      return (
        g.rfpNo.toLowerCase().includes(q) ||
        g.developer.toLowerCase().includes(q) ||
        g.billerSummary.toLowerCase().includes(q) ||
        sf.toLowerCase().includes(q) ||
        g.rows.some((r) => r.accountNo.toLowerCase().includes(q)) ||
        glList.some((gl) => gl.glStatus.toLowerCase().includes(q))
      );
    });
  }, [data, replenishmentByKey, glTimelineByKey, rfpSourceFundMap, liqStatusFilter, devFilter, sourceFundFilter, search]);

  const selectablePendingRfpGroups = useMemo(
    () =>
      filteredRfpGroups.filter((g) => {
        const rep = replenishmentByKey.get(g.groupKey.toLowerCase());
        return !(rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus)));
      }),
    [filteredRfpGroups, replenishmentByKey]
  );

  const developers = useMemo(() => {
    const s = new Set<string>();
    (data?.onlinePaymentRows || []).forEach((r) => {
      if (r.developer) s.add(r.developer.toUpperCase());
    });
    (data?.onlineRfpGroups || []).forEach((g) => {
      if (g.developer) s.add(g.developer.toUpperCase());
    });
    return Array.from(s).sort();
  }, [data]);

  const allSourceFunds = useMemo(() => {
    const s = new Set<string>(SOURCE_FUND_PRESETS);
    (data?.onlinePaymentRows || []).forEach((r) => {
      const sf = resolveRowSourceFund(r);
      if (sf) s.add(sf);
    });
    Object.values(rfpSourceFundMap).forEach((sf) => {
      if (sf) s.add(sf);
    });
    return Array.from(s);
  }, [data, rfpSourceFundMap]);

  const openMarkPaidModal = (rows: OnlinePaymentRecord[]) => {
    setMarkPaidRows(rows);
    const initAmounts: Record<number, string> = {};
    rows.forEach((r) => {
      const num = parseMoneyNumber(r.totalDue) ?? 0;
      initAmounts[r.rowIndex] = num > 0 ? num.toFixed(2) : '';
    });
    setActualAmountsByRow(initAmounts);
    setPayDate(getTodayIsoDate());
    setTxFee('');
    setTransferFee('');
    setSourceFundPreset(SOURCE_FUND_PRESETS[0]);
    setSourceFundCustom('');
    setChannelText('GCash');
    setPaymentRef('');
  };

  const handleConfirmMarkPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!markPaidRows || markPaidRows.length === 0) return;
    const resolvedSourceFund =
      sourceFundPreset === '__CUSTOM__' ? sourceFundCustom.trim() : sourceFundPreset;
    if (!resolvedSourceFund) return;
    setSubmitting(true);
    setToast(null);
    try {
      const txNum = parseMoneyNumber(txFee) ?? 0;
      const trNum = parseMoneyNumber(transferFee) ?? 0;
      const combinedChannelSource = [channelText.trim(), resolvedSourceFund]
        .filter(Boolean)
        .join(' · ');
      const payload = markPaidRows.map((r, idx) => {
        const rawActual = (actualAmountsByRow[r.rowIndex] || '').trim();
        const actualNum = parseMoneyNumber(rawActual);
        return {
          rowIndex: r.rowIndex,
          soaId: r.soaId,
          accountNo: r.accountNo,
          paymentDate: payDate,
          actualAmountPaid: actualNum !== null && actualNum > 0 ? actualNum.toFixed(2) : '',
          transactionFee: idx === 0 && txNum > 0 ? String(txNum) : '',
          transferFee: idx === 0 && trNum > 0 ? String(trNum) : '',
          sourceFund: resolvedSourceFund,
          channelSourceFund: combinedChannelSource,
          paymentRef: paymentRef.trim(),
        };
      });
      const res = await submitDeskMarkPaidOnline(appsScriptUrl, token, payload);
      setMarkPaidRows(null);
      setInspectRow(null);
      setToast({
        tone: 'success',
        text: `Marked ${res.updatedCount} bill(s) Paid Online (${resolvedSourceFund} · ${res.picName}). Moved to "For RFP".`,
      });
      await loadWorkspace();
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to mark paid online.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmLogGl = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!glModalGroup) return;
    const statusText = glStatusPreset === '__CUSTOM__' ? glStatusCustom.trim() : glStatusPreset;
    if (!statusText) return;
    setSubmitting(true);
    setToast(null);
    try {
      const res = await submitDeskLogGlStatus(appsScriptUrl, token, {
        rfpKey: glModalGroup.groupKey,
        dateChecked: glDateChecked,
        glDate: glMilestoneDate,
        glStatus: statusText,
      });
      setGlModalGroup(null);
      setToast({
        tone: 'success',
        text:
          res.appended > 0
            ? `Logged GL Status "${statusText}" for ${glModalGroup.groupKey}.`
            : `Milestone "${statusText}" (${glMilestoneDate}) is already logged for ${glModalGroup.groupKey}.`,
      });
      await loadWorkspace();
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to log GL status.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmTagReplenished = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!repModalGroups || repModalGroups.length === 0) return;
    setSubmitting(true);
    setToast(null);
    try {
      await submitDeskTagReplenished(appsScriptUrl, token, {
        groups: repModalGroups,
        dateReplenished: repDateReceived,
        remarks: repRemarks.trim(),
        sourceFundByGroupKey: rfpSourceFundMap,
      });
      const count = repModalGroups.length;
      setRepModalGroups(null);
      setToast({
        tone: 'success',
        text: `Tagged ${count} RFP${count === 1 ? '' : 's'} as Replenished (${formatDisplayDate(repDateReceived)}).`,
      });
      await loadWorkspace();
    } catch (err) {
      setToast({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to tag replenished.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleExportForRfpCsv = () => {
    const headers = [
      'Date Paid',
      'Payee',
      'Account No',
      'Period',
      'Developer',
      'Encoded Due',
      'Actual Paid',
      'Tx Fee',
      'Transfer Fee',
      'Total Paid',
      'Days Awaiting RFP',
      'Source Fund',
      'Channel / Source Fund',
      'Payment Ref / OR',
      'Paid By',
    ];
    const rows = forRfpRows.map((r) => {
      const encoded = parseMoneyNumber(r.totalDue) ?? 0;
      const actual = getEffectivePaidPrincipal(r);
      const tx = parseMoneyNumber(r.transactionFee) ?? 0;
      const tr = parseMoneyNumber(r.transferFee) ?? 0;
      const days = daysBetweenIso(r.paymentDate || '', todayIso);
      return [
        r.paymentDate || '',
        r.payee,
        r.accountNo,
        `${r.month} ${r.year}`.trim(),
        r.developer,
        encoded.toFixed(2),
        actual.toFixed(2),
        tx.toFixed(2),
        tr.toFixed(2),
        (actual + tx + tr).toFixed(2),
        days !== null ? String(days) : '',
        resolveRowSourceFund(r),
        r.channelSourceFund || '',
        r.paymentRef || '',
        r.paidBy || '',
      ];
    });
    exportRowsToCsv(`For_RFP_Online_Paid_${todayIso}.csv`, headers, rows);
  };

  const renderToPayRow = (r: OnlinePaymentRecord) => {
    const urgent = isUrgentDueDate(r.dueDate);
    const checked = selectedRowIndices.has(r.rowIndex);
    const coveredPeriods = r.cells?.CoveredPeriods || '';
    const soaInfo = r.soaId ? data?.soaById[r.soaId.toLowerCase()] : undefined;
    const arrearNum = parseMoneyNumber(soaInfo?.arrear || '') ?? 0;

    return (
      <tr key={r.rowIndex} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
        <td className="px-3 py-2.5 text-center">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => {
              setSelectedRowIndices((prev) => {
                const next = new Set(prev);
                if (e.target.checked) next.add(r.rowIndex);
                else next.delete(r.rowIndex);
                return next;
              });
            }}
          />
        </td>
        <td className="px-3 py-2.5">
          <div className="font-mono font-semibold text-slate-900 dark:text-white">{r.accountNo}</div>
          <div className="text-[10.5px] text-slate-500">
            {r.soaId}
            {soaInfo?.site ? ` · ${soaInfo.site}` : ''}
          </div>
        </td>
        <td className="px-3 py-2.5">
          <div className="font-medium">
            {r.month} {r.year}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-1">
            {coveredPeriods && (
              <span className="inline-block rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-900/40 dark:text-indigo-300">
                Multi-month: {coveredPeriods}
              </span>
            )}
            {arrearNum > 0 && (
              <span className="inline-block rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">
                Arrears: {formatPesoDisplay(arrearNum)}
              </span>
            )}
          </div>
        </td>
        <td className="px-3 py-2.5">
          <div className="font-medium text-slate-900 dark:text-white">{r.payee || '—'}</div>
          <div className="text-[11px] text-slate-500">{r.developer || '—'}</div>
        </td>
        <td className="px-3 py-2.5">
          <span
            className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-mono text-[11px] font-semibold ${
              urgent
                ? 'bg-rose-50 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300'
                : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
            }`}
          >
            {urgent && <AlertTriangle className="h-3 w-3" />}
            {r.dueDate ? formatDisplayDate(r.dueDate) : '—'}
          </span>
        </td>
        <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 dark:text-white">
          {formatPesoDisplay(r.totalDue)}
        </td>
        <td className="px-3 py-2.5 text-center">
          <button
            type="button"
            onClick={() => setInspectRow(r)}
            className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50/70 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300"
          >
            <Eye className="h-3 w-3" /> View SOA
          </button>
        </td>
        <td className="px-3 py-2.5 text-right">
          <button
            type="button"
            onClick={() => openMarkPaidModal([r])}
            className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
          >
            <CheckCircle2 className="h-3 w-3" /> Mark Paid
          </button>
        </td>
      </tr>
    );
  };

  const renderForRfpRow = (r: OnlinePaymentRecord) => {
    const encoded = parseMoneyNumber(r.totalDue) ?? 0;
    const actual = getEffectivePaidPrincipal(r);
    const hasDiff = Math.abs(actual - encoded) > 0.009;
    const fees = (parseMoneyNumber(r.transactionFee) ?? 0) + (parseMoneyNumber(r.transferFee) ?? 0);
    const age = daysBetweenIso(r.paymentDate || '', todayIso);
    const sf = resolveRowSourceFund(r);

    return (
      <tr key={r.rowIndex} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
        <td className="px-3 py-2.5">
          <div className="font-mono font-semibold">{r.accountNo}</div>
          <div className="text-[11px] text-slate-500">
            {r.month} {r.year}
          </div>
        </td>
        <td className="px-3 py-2.5">
          <div className="font-medium">{r.payee || '—'}</div>
          <div className="text-[11px] text-slate-500">{r.developer || '—'}</div>
        </td>
        <td className="px-3 py-2.5 text-right font-mono">
          <div>{formatPesoDisplay(actual)}</div>
          {hasDiff && (
            <div className="text-[10px] text-amber-700 dark:text-amber-300">
              SOA: {formatPesoDisplay(encoded)}
            </div>
          )}
        </td>
        <td className="px-3 py-2.5 text-right font-mono text-slate-600 dark:text-slate-400">
          {fees > 0 ? formatPesoDisplay(fees) : '—'}
        </td>
        <td className="px-3 py-2.5 text-right font-mono font-bold">
          {formatPesoDisplay(actual + fees)}
        </td>
        <td className="px-3 py-2.5">
          <div className="font-mono text-[11px]">
            {r.paymentDate ? formatDisplayDate(r.paymentDate) : '—'}
          </div>
          {age !== null && (
            <span
              className={`mt-0.5 inline-block rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                age >= 7
                  ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                  : age >= 3
                  ? 'bg-amber-100 text-amber-900 dark:bg-amber-900/50 dark:text-amber-200'
                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200'
              }`}
            >
              {age}d for RFP
            </span>
          )}
        </td>
        <td className="px-3 py-2.5 text-[11px]">
          {sf && (
            <span className="inline-block rounded-md border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10.5px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
              {sf}
            </span>
          )}
          <div className="mt-0.5 text-slate-500">
            {[r.paymentRef, r.paidBy].filter(Boolean).join(' · ') || '—'}
          </div>
        </td>
      </tr>
    );
  };

  // Error / Revoked / Missing Token Screen
  if (!loading && error && !data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 dark:bg-slate-950">
        <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-rose-700 dark:bg-rose-900/40 dark:text-rose-300">
            <Lock className="h-6 w-6" />
          </div>
          <h1 className="mt-4 text-base font-bold text-slate-900 dark:text-white">
            Online Payment Desk — Access Restricted
          </h1>
          <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{error}</p>
          <button
            type="button"
            onClick={() => void loadWorkspace()}
            className="mt-4 inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-indigo-600 dark:hover:bg-indigo-500"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Retry Connection
          </button>
        </div>
      </div>
    );
  }

  const inspectSoa = inspectRow?.soaId ? data?.soaById[inspectRow.soaId.toLowerCase()] : undefined;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Focused Header */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2.5">
            <PortalLogo className="h-8 w-8" />
            <div>
              <h1 className="text-sm font-bold tracking-tight text-slate-900 dark:text-white sm:text-base">
                Online Payment Desk
              </h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Utility Bills · Simplified PIC Workbench
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {data && (
              <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                <span>PIC: {data.pic.picName}</span>
                <span className="text-[10px] font-normal opacity-75">
                  ({data.pic.roleScope === 'online_payer' ? 'Payer' : data.pic.roleScope === 'liquidation_gl' ? 'Liquidation/GL' : 'Full'})
                </span>
              </div>
            )}
            <button
              type="button"
              onClick={() => void loadWorkspace()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={toggleDarkMode}
              className="inline-flex items-center justify-center rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
              aria-label="Toggle theme"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* 3-Tab Navigation Bar */}
        <div className="mx-auto flex max-w-[1440px] gap-1 overflow-x-auto px-4 sm:px-6">
          {canTab1 && (
            <button
              type="button"
              onClick={() => setActiveTab('to_pay')}
              className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                activeTab === 'to_pay'
                  ? 'border-indigo-600 text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
              }`}
            >
              <CreditCard className="h-3.5 w-3.5" />
              1. To Pay Online
              <span className="rounded-full bg-indigo-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
                {toPayRows.length}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveTab('for_rfp')}
            className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
              activeTab === 'for_rfp'
                ? 'border-amber-600 text-amber-800 dark:border-amber-400 dark:text-amber-300'
                : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
            }`}
          >
            <Clock className="h-3.5 w-3.5" />
            2. For RFP
            <span className="rounded-full bg-amber-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">
              {forRfpRows.length}
            </span>
          </button>
          {canTab3 && (
            <button
              type="button"
              onClick={() => setActiveTab('liquidation_gl')}
              className={`inline-flex items-center gap-2 border-b-2 px-3 py-2.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                activeTab === 'liquidation_gl'
                  ? 'border-teal-600 text-teal-800 dark:border-teal-400 dark:text-teal-300'
                  : 'border-transparent text-slate-600 hover:text-slate-900 dark:text-slate-400'
              }`}
            >
              <Landmark className="h-3.5 w-3.5" />
              3. Fund Liquidation &amp; GL Tracker
              <span className="rounded-full bg-teal-100 px-2 py-0.5 font-mono text-[10.5px] font-bold text-teal-900 dark:bg-teal-900/50 dark:text-teal-200">
                {tab3Metrics.rfpAwaitingCount}
              </span>
            </button>
          )}
        </div>
      </header>

      <main className="mx-auto max-w-[1440px] space-y-4 px-4 py-5 sm:px-6">
        {toast && (
          <div
            className={`flex items-center justify-between rounded-lg border px-4 py-2.5 text-xs font-medium ${
              toast.tone === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-200'
                : 'border-rose-200 bg-rose-50 text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'
            }`}
          >
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="ml-3 opacity-70 hover:opacity-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Shared Search, Filter & Grouping Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search account, payee, RFP No, fund, GL…"
                className="w-64 rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 focus:border-indigo-400 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-white"
              />
            </div>
            <select
              value={devFilter}
              onChange={(e) => setDevFilter(e.target.value)}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All Developers</option>
              {developers.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
            {(activeTab === 'for_rfp' || activeTab === 'liquidation_gl') && (
              <select
                value={sourceFundFilter}
                onChange={(e) => setSourceFundFilter(e.target.value)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
              >
                <option value="ALL">All Source Funds</option>
                {allSourceFunds.map((sf) => (
                  <option key={sf} value={sf}>
                    {sf}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {activeTab === 'to_pay' && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setToPayGroupMode((m) => (m === 'due_payee' ? 'flat' : 'due_payee'))
                  }
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold ${
                    toPayGroupMode === 'due_payee'
                      ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-200'
                      : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  {toPayGroupMode === 'due_payee' ? 'Grouped: Due Date → Payee' : 'Group: Due Date → Payee'}
                </button>
                {selectedRowIndices.size > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      openMarkPaidModal(toPayRows.filter((r) => selectedRowIndices.has(r.rowIndex)))
                    }
                    className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Mark Selected Paid ({selectedRowIndices.size})
                  </button>
                )}
              </>
            )}

            {activeTab === 'for_rfp' && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    setForRfpGroupMode((m) => (m === 'paid_payee' ? 'flat' : 'paid_payee'))
                  }
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-semibold ${
                    forRfpGroupMode === 'paid_payee'
                      ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-200'
                      : 'border-slate-200 bg-white text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  {forRfpGroupMode === 'paid_payee' ? 'Grouped: Date Paid → Payee' : 'Group: Date Paid → Payee'}
                </button>
                <button
                  type="button"
                  onClick={handleExportForRfpCsv}
                  disabled={forRfpRows.length === 0}
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export CSV
                </button>
              </>
            )}

            {activeTab === 'liquidation_gl' && (
              <>
                {selectedRfpKeys.size > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const picked = selectablePendingRfpGroups.filter((g) =>
                        selectedRfpKeys.has(g.groupKey)
                      );
                      if (picked.length > 0) {
                        setRepModalGroups(picked);
                        setRepDateReceived(todayIso);
                        setRepRemarks('');
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-700"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Tag Selected Replenished ({selectedRfpKeys.size})
                  </button>
                )}
                <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-800">
                  {(['pending', 'replenished', 'all'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setLiqStatusFilter(st)}
                      className={`rounded px-2.5 py-1 font-semibold capitalize ${
                        liqStatusFilter === st
                          ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* ==================== TAB 1: TO PAY ONLINE ==================== */}
        {activeTab === 'to_pay' && canTab1 && (
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
            <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
              <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                <tr>
                  <th className="w-9 px-3 py-2.5 text-center">
                    <input
                      type="checkbox"
                      checked={toPayRows.length > 0 && selectedRowIndices.size === toPayRows.length}
                      onChange={(e) => {
                        if (e.target.checked) {
                          setSelectedRowIndices(new Set(toPayRows.map((r) => r.rowIndex)));
                        } else {
                          setSelectedRowIndices(new Set());
                        }
                      }}
                    />
                  </th>
                  <th className="px-3 py-2.5 text-left">Account No</th>
                  <th className="px-3 py-2.5 text-left">Period &amp; Arrears</th>
                  <th className="px-3 py-2.5 text-left">Payee &amp; Developer</th>
                  <th className="px-3 py-2.5 text-left">Due Date</th>
                  <th className="px-3 py-2.5 text-right">Amount Due</th>
                  <th className="px-3 py-2.5 text-center">Details &amp; Scan</th>
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {toPayRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                      {loading ? 'Loading bills to pay online…' : 'All queued online bills are paid!'}
                    </td>
                  </tr>
                ) : toPayGroupMode === 'flat' ? (
                  toPayRows.map(renderToPayRow)
                ) : (
                  toPayNestedGroups.map((dueGrp) => {
                    const urgentDue =
                      dueGrp.primaryKey !== 'NO_DUE_DATE' && isUrgentDueDate(dueGrp.primaryKey);
                    return (
                      <Fragment key={dueGrp.primaryKey}>
                        <tr className="bg-slate-100/90 dark:bg-slate-800/80">
                          <td colSpan={8} className="px-3 py-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                                    urgentDue
                                      ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200'
                                      : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200'
                                  }`}
                                >
                                  Due: {dueGrp.primaryLabel}
                                </span>
                                <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                                  {dueGrp.primaryCount} bill{dueGrp.primaryCount === 1 ? '' : 's'}
                                </span>
                              </div>
                              <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                                {formatPesoDisplay(dueGrp.primaryTotal)}
                              </span>
                            </div>
                          </td>
                        </tr>
                        {dueGrp.subGroups.map((sub) => {
                          const allSubSelected = sub.rows.every((x) =>
                            selectedRowIndices.has(x.rowIndex)
                          );
                          return (
                            <Fragment key={sub.payeeKey}>
                              <tr className="bg-indigo-50/40 dark:bg-indigo-950/20">
                                <td className="px-3 py-1.5 text-center">
                                  <input
                                    type="checkbox"
                                    checked={allSubSelected}
                                    title={`Select all ${sub.payeeLabel} bills for ${dueGrp.primaryLabel}`}
                                    onChange={(e) => {
                                      setSelectedRowIndices((prev) => {
                                        const next = new Set(prev);
                                        sub.rows.forEach((x) => {
                                          if (e.target.checked) next.add(x.rowIndex);
                                          else next.delete(x.rowIndex);
                                        });
                                        return next;
                                      });
                                    }}
                                  />
                                </td>
                                <td colSpan={7} className="px-3 py-1.5">
                                  <div className="flex items-center justify-between">
                                    <span className="text-[11px] font-bold text-indigo-900 dark:text-indigo-200">
                                      ↳ Payee: {sub.payeeLabel}{' '}
                                      <span className="font-normal text-slate-500">
                                        ({sub.rows.length})
                                      </span>
                                    </span>
                                    <span className="font-mono text-[11px] font-semibold text-indigo-800 dark:text-indigo-300">
                                      Subtotal: {formatPesoDisplay(sub.subtotal)}
                                    </span>
                                  </div>
                                </td>
                              </tr>
                              {sub.rows.map(renderToPayRow)}
                            </Fragment>
                          );
                        })}
                      </Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* ==================== TAB 2: FOR RFP ==================== */}
        {activeTab === 'for_rfp' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs text-amber-950 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              <div>
                <strong>For RFP (Left-Behind Payment Check):</strong> Bills already tagged{' '}
                <strong>Paid Online</strong> that have <strong>no active RFP yet</strong> in{' '}
                <code>RFP_Request</code>.
              </div>
              <div className="font-mono font-bold">
                Total For RFP: {formatPesoDisplay(tab3Metrics.paidNoRfpTotal)} ({forRfpRows.length} bills)
              </div>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="px-3 py-2.5 text-left">Account &amp; Period</th>
                    <th className="px-3 py-2.5 text-left">Payee / Dev</th>
                    <th className="px-3 py-2.5 text-right">Actual Paid</th>
                    <th className="px-3 py-2.5 text-right">Fees (Tx + Tr)</th>
                    <th className="px-3 py-2.5 text-right">Total Paid</th>
                    <th className="px-3 py-2.5 text-left">Date Paid &amp; Age</th>
                    <th className="px-3 py-2.5 text-left">Source Fund / Ref / PIC</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {forRfpRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-10 text-center text-slate-500">
                        Zero left-behind bills — every paid online SOA already has an active RFP!
                      </td>
                    </tr>
                  ) : forRfpGroupMode === 'flat' ? (
                    forRfpRows.map(renderForRfpRow)
                  ) : (
                    forRfpNestedGroups.map((paidGrp) => (
                      <Fragment key={paidGrp.primaryKey}>
                        <tr className="bg-amber-50/90 dark:bg-amber-950/40">
                          <td colSpan={7} className="px-3 py-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <span className="rounded bg-amber-200/80 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-950 dark:bg-amber-900/60 dark:text-amber-200">
                                  Date Paid: {paidGrp.primaryLabel}
                                </span>
                                <span className="text-[11px] font-medium text-amber-900 dark:text-amber-300">
                                  {paidGrp.primaryCount} bill{paidGrp.primaryCount === 1 ? '' : 's'}
                                </span>
                              </div>
                              <span className="font-mono text-xs font-bold text-amber-950 dark:text-amber-100">
                                {formatPesoDisplay(paidGrp.primaryTotal)}
                              </span>
                            </div>
                          </td>
                        </tr>
                        {paidGrp.subGroups.map((sub) => (
                          <Fragment key={sub.payeeKey}>
                            <tr className="bg-slate-50/90 dark:bg-slate-800/50">
                              <td colSpan={7} className="px-4 py-1.5">
                                <div className="flex items-center justify-between">
                                  <span className="text-[11px] font-bold text-slate-800 dark:text-slate-200">
                                    ↳ Payee: {sub.payeeLabel}{' '}
                                    <span className="font-normal text-slate-500">
                                      ({sub.rows.length})
                                    </span>
                                  </span>
                                  <span className="font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                                    Subtotal: {formatPesoDisplay(sub.subtotal)}
                                  </span>
                                </div>
                              </td>
                            </tr>
                            {sub.rows.map(renderForRfpRow)}
                          </Fragment>
                        ))}
                      </Fragment>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* ==================== TAB 3: FUND LIQUIDATION & GL_TRACKER ==================== */}
        {activeTab === 'liquidation_gl' && canTab3 && (
          <div className="space-y-4">
            {/* Revolving Fund Exposure & Aging Strip */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  For RFP (Paid, No RFP Yet)
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-amber-700 dark:text-amber-300">
                  {formatPesoDisplay(tab3Metrics.paidNoRfpTotal)}
                </div>
                <div className="text-[11px] text-slate-500">{forRfpRows.length} bill(s)</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  RFP Created (Awaiting Credit)
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-indigo-700 dark:text-indigo-300">
                  {formatPesoDisplay(tab3Metrics.rfpAwaitingTotal)}
                </div>
                <div className="text-[11px] text-slate-500">{tab3Metrics.rfpAwaitingCount} RFP(s)</div>
              </div>
              <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3.5 dark:border-teal-800/60 dark:bg-teal-950/30">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-teal-800 dark:text-teal-300">
                  Total Unreplenished Exposure
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-teal-900 dark:text-teal-200">
                  {formatPesoDisplay(tab3Metrics.totalExposure)}
                </div>
                <div className="text-[11px] text-teal-700 dark:text-teal-400">Revolving fund cash out</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
                <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Pending RFP Aging Buckets
                </div>
                <div className="mt-1.5 grid grid-cols-4 gap-1 text-center font-mono text-[10.5px]">
                  <div className="rounded bg-emerald-50 py-1 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">
                    <div className="font-bold">{tab3Metrics.buckets.d0_3.count}</div>
                    <div>0–3d</div>
                  </div>
                  <div className="rounded bg-sky-50 py-1 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200">
                    <div className="font-bold">{tab3Metrics.buckets.d4_7.count}</div>
                    <div>4–7d</div>
                  </div>
                  <div className="rounded bg-amber-50 py-1 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">
                    <div className="font-bold">{tab3Metrics.buckets.d8_14.count}</div>
                    <div>8–14d</div>
                  </div>
                  <div className="rounded bg-rose-50 py-1 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200">
                    <div className="font-bold">{tab3Metrics.buckets.d15p.count}</div>
                    <div>15d+</div>
                  </div>
                </div>
              </div>
            </div>

            {/* Online RFPs & GL_Tracker Table */}
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="w-9 px-2 py-2.5 text-center">
                      <input
                        type="checkbox"
                        checked={
                          selectablePendingRfpGroups.length > 0 &&
                          selectedRfpKeys.size === selectablePendingRfpGroups.length
                        }
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedRfpKeys(
                              new Set(selectablePendingRfpGroups.map((g) => g.groupKey))
                            );
                          } else {
                            setSelectedRfpKeys(new Set());
                          }
                        }}
                      />
                    </th>
                    <th className="w-8 px-1 py-2.5" />
                    <th className="px-3 py-2.5 text-left">RFP Key &amp; Source Fund</th>
                    <th className="px-3 py-2.5 text-right">RFP Amount</th>
                    <th className="px-3 py-2.5 text-left">Expected &amp; Age</th>
                    <th className="px-3 py-2.5 text-left">Latest GL Status</th>
                    <th className="px-3 py-2.5 text-left">Replenishment</th>
                    <th className="px-3 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredRfpGroups.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="px-4 py-10 text-center text-slate-500">
                        No Online RFPs match the current filter.
                      </td>
                    </tr>
                  ) : (
                    filteredRfpGroups.map((g) => {
                      const rep = replenishmentByKey.get(g.groupKey.toLowerCase());
                      const isReplenished = Boolean(
                        rep && (rep.dateReplenished || /replenished/i.test(rep.replenishmentStatus))
                      );
                      const glList = glTimelineByKey.get(g.groupKey.toLowerCase()) || [];
                      const latestGl = glList.length > 0 ? glList[glList.length - 1] : null;
                      const rfpAge = daysBetweenIso(g.rfpDate, todayIso);
                      const overdueDays =
                        !isReplenished && g.expectedEbanking
                          ? daysBetweenIso(g.expectedEbanking, todayIso)
                          : null;
                      const daysSinceCheck = latestGl
                        ? daysBetweenIso(latestGl.dateChecked || latestGl.glDate, todayIso)
                        : null;
                      const isExpanded = expandedRfpKey === g.groupKey;
                      const resolvedSf = rfpSourceFundMap[g.groupKey.toLowerCase()] || '';

                      return (
                        <Fragment key={g.groupKey}>
                          <tr className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                            <td className="px-2 py-2.5 text-center">
                              {!isReplenished && (
                                <input
                                  type="checkbox"
                                  checked={selectedRfpKeys.has(g.groupKey)}
                                  onChange={(e) => {
                                    setSelectedRfpKeys((prev) => {
                                      const next = new Set(prev);
                                      if (e.target.checked) next.add(g.groupKey);
                                      else next.delete(g.groupKey);
                                      return next;
                                    });
                                  }}
                                />
                              )}
                            </td>
                            <td className="px-1 py-2.5 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRfpKey(isExpanded ? null : g.groupKey)
                                }
                                className="rounded p-1 text-slate-400 hover:text-slate-700"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="h-4 w-4" />
                                ) : (
                                  <ChevronRight className="h-4 w-4" />
                                )}
                              </button>
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-mono font-bold text-slate-900 dark:text-white">
                                {g.groupKey}
                              </div>
                              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                <span>
                                  {g.rfpDate ? formatDisplayDate(g.rfpDate) : '—'} · {g.accountCount}{' '}
                                  bill{g.accountCount === 1 ? '' : 's'}
                                </span>
                                {resolvedSf && (
                                  <span className="rounded border border-sky-200 bg-sky-50 px-1.5 py-0.2 text-[10px] font-semibold text-sky-800 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
                                    {resolvedSf}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono font-bold">
                              {formatPesoDisplay(g.totalAmount)}
                            </td>
                            <td className="px-3 py-2.5">
                              <div className="font-mono text-[11px]">
                                Exp: {g.expectedEbanking ? formatDisplayDate(g.expectedEbanking) : '—'}
                              </div>
                              <div className="mt-0.5 flex flex-wrap gap-1">
                                {rfpAge !== null && (
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                    {rfpAge}d old
                                  </span>
                                )}
                                {overdueDays !== null && overdueDays > 0 && (
                                  <span className="rounded bg-rose-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-rose-800 dark:bg-rose-900/50 dark:text-rose-200">
                                    +{overdueDays}d overdue
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="px-3 py-2.5">
                              {latestGl ? (
                                <div>
                                  <span className="inline-block rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200">
                                    {latestGl.glStatus}
                                  </span>
                                  <div className="mt-0.5 text-[10.5px] text-slate-500">
                                    GL: {latestGl.glDate ? formatDisplayDate(latestGl.glDate) : '—'}
                                    {daysSinceCheck !== null ? ` · checked ${daysSinceCheck}d ago` : ''}
                                  </div>
                                </div>
                              ) : (
                                <span className="text-slate-400">No GL update yet</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5">
                              {isReplenished ? (
                                <div>
                                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-200">
                                    <CheckCircle2 className="h-3 w-3" /> Replenished
                                  </span>
                                  <div className="mt-0.5 font-mono text-[10.5px] text-slate-500">
                                    {rep?.dateReplenished ? formatDisplayDate(rep.dateReplenished) : ''}
                                  </div>
                                </div>
                              ) : (
                                <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[10.5px] font-semibold text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">
                                  For Replenishment
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-right">
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setGlModalGroup(g);
                                    setGlDateChecked(todayIso);
                                    setGlMilestoneDate(todayIso);
                                    setGlStatusPreset(GL_STATUS_PRESETS[0]);
                                    setGlStatusCustom('');
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-200"
                                >
                                  <Plus className="h-3 w-3" /> Log GL
                                </button>
                                {!isReplenished && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setRepModalGroups([g]);
                                      setRepDateReceived(todayIso);
                                      setRepRemarks('');
                                    }}
                                    className="inline-flex items-center gap-1 rounded-md bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700"
                                  >
                                    <CheckCircle2 className="h-3 w-3" /> Tag Replenished
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>

                          {/* Expanded GL_Tracker Milestone Timeline + Covered SOAs */}
                          {isExpanded && (
                            <tr className="bg-slate-50/70 dark:bg-slate-800/30">
                              <td colSpan={8} className="px-5 py-4">
                                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
                                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                                      GL_Tracker Milestone Timeline ({glList.length})
                                    </div>
                                    {glList.length === 0 ? (
                                      <p className="mt-2 text-xs text-slate-500">
                                        No GL milestones logged yet. Click &quot;+ Log GL&quot; to record the first accounting status.
                                      </p>
                                    ) : (
                                      <ol className="mt-2.5 space-y-2 border-l-2 border-indigo-200 pl-3 dark:border-indigo-800">
                                        {glList.map((gl, idx) => {
                                          const prevGl = idx > 0 ? glList[idx - 1] : null;
                                          const stageDays = prevGl
                                            ? daysBetweenIso(
                                                prevGl.glDate || prevGl.dateChecked,
                                                gl.glDate || gl.dateChecked
                                              )
                                            : daysBetweenIso(g.rfpDate, gl.glDate || gl.dateChecked);
                                          return (
                                            <li key={`${gl.rfpKey}-${idx}`} className="text-xs">
                                              <div className="flex flex-wrap items-center gap-2">
                                                <span className="font-semibold text-slate-900 dark:text-white">
                                                  {gl.glStatus}
                                                </span>
                                                {stageDays !== null && (
                                                  <span
                                                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                                      stageDays >= 5
                                                        ? 'bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-200'
                                                        : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                                                    }`}
                                                  >
                                                    +{stageDays}d from {idx === 0 ? 'RFP' : 'prev stage'}
                                                  </span>
                                                )}
                                              </div>
                                              <div className="text-[11px] text-slate-500">
                                                GL Date: {gl.glDate ? formatDisplayDate(gl.glDate) : '—'} · Checked:{' '}
                                                {gl.dateChecked ? formatDisplayDate(gl.dateChecked) : '—'}
                                                {gl.encodedBy ? ` · by ${gl.encodedBy}` : ''}
                                              </div>
                                            </li>
                                          );
                                        })}
                                      </ol>
                                    )}
                                  </div>

                                  <div className="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-700 dark:bg-slate-900">
                                    <div className="text-[11px] font-bold uppercase tracking-wide text-slate-600 dark:text-slate-300">
                                      Covered SOAs ({g.rows.length})
                                    </div>
                                    <div className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                                      {g.rows.map((r) => (
                                        <div
                                          key={r.rowIndex}
                                          className="flex items-center justify-between py-1.5 text-xs"
                                        >
                                          <div>
                                            <span className="font-mono font-semibold">{r.accountNo}</span>{' '}
                                            <span className="text-slate-500">
                                              · {r.month} {r.year} · {r.biller}
                                            </span>
                                          </div>
                                          <span className="font-mono font-semibold">
                                            {formatPesoDisplay(r.rfpAmount)}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </main>

      {/* ==================== SPLIT SOA DETAILS + ATTACHMENT PREVIEW MODAL ==================== */}
      {inspectRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4">
          <div className="flex h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3 dark:border-slate-800">
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Encoded SOA Details &amp; Attachment — {inspectRow.accountNo}
                </h3>
                <p className="text-xs text-slate-500">
                  {inspectRow.month} {inspectRow.year} · {inspectRow.payee} ({inspectRow.developer})
                </p>
              </div>
              <div className="flex items-center gap-2">
                {inspectRow.link && (
                  <a
                    href={inspectRow.link}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200"
                  >
                    <ExternalLink className="h-3.5 w-3.5" /> Open Scan
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => openMarkPaidModal([inspectRow])}
                  className="inline-flex items-center gap-1 rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" /> Mark Paid Online
                </button>
                <button
                  type="button"
                  onClick={() => setInspectRow(null)}
                  className="rounded-md p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-slate-200 overflow-hidden lg:grid-cols-12 lg:divide-x lg:divide-y-0 dark:divide-slate-800">
              {/* Left: Encoded SOA Details */}
              <div className="overflow-y-auto p-4 lg:col-span-5">
                <div className="space-y-3 text-xs">
                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/40">
                    <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
                      Bill Identity
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
                      <div>
                        <dt className="text-[10.5px] text-slate-500">SOA ID</dt>
                        <dd className="font-mono font-semibold">{inspectRow.soaId || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Account No</dt>
                        <dd className="font-mono font-semibold">{inspectRow.accountNo || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Payee / Biller</dt>
                        <dd className="font-semibold">{inspectRow.payee || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Developer / Site</dt>
                        <dd className="font-semibold">
                          {[inspectRow.developer, inspectSoa?.site].filter(Boolean).join(' · ') || '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Billing Period</dt>
                        <dd className="font-semibold">
                          {inspectRow.month} {inspectRow.year}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Type</dt>
                        <dd className="font-semibold">{inspectSoa?.type || inspectRow.type || 'Bills'}</dd>
                      </div>
                      {inspectRow.cells?.CoveredPeriods && (
                        <div className="col-span-2">
                          <dt className="text-[10.5px] text-slate-500">Covered Periods (Multi-Month)</dt>
                          <dd className="font-semibold text-indigo-700 dark:text-indigo-300">
                            {inspectRow.cells.CoveredPeriods}
                          </dd>
                        </div>
                      )}
                    </dl>
                  </div>

                  <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 dark:border-slate-800 dark:bg-slate-800/40">
                    <div className="text-[10.5px] font-bold uppercase tracking-wide text-slate-500">
                      Dates &amp; Consumption
                    </div>
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-2">
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Cycle From</dt>
                        <dd className="font-mono">
                          {inspectSoa?.dateFrom ? formatDisplayDate(inspectSoa.dateFrom) : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Cycle To</dt>
                        <dd className="font-mono">
                          {inspectSoa?.dateTo ? formatDisplayDate(inspectSoa.dateTo) : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Due Date</dt>
                        <dd className="font-mono font-bold text-rose-700 dark:text-rose-300">
                          {inspectRow.dueDate ? formatDisplayDate(inspectRow.dueDate) : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Grace Period</dt>
                        <dd className="font-mono">
                          {inspectSoa?.gracePeriod ? formatDisplayDate(inspectSoa.gracePeriod) : '—'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Consumption</dt>
                        <dd className="font-mono">{inspectSoa?.consumption || '—'}</dd>
                      </div>
                      <div>
                        <dt className="text-[10.5px] text-slate-500">Pay Method</dt>
                        <dd className="font-semibold">{inspectRow.payType || 'Online'}</dd>
                      </div>
                    </dl>
                  </div>

                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 dark:border-indigo-800/60 dark:bg-indigo-950/30">
                    <div className="text-[10.5px] font-bold uppercase tracking-wide text-indigo-800 dark:text-indigo-300">
                      Encoded Amounts
                    </div>
                    <dl className="mt-2 space-y-1.5">
                      <div className="flex justify-between">
                        <dt className="text-slate-600 dark:text-slate-400">Arrear / Previous Balance</dt>
                        <dd className="font-mono font-semibold">
                          {inspectSoa?.arrear ? formatPesoDisplay(inspectSoa.arrear) : '₱0.00'}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-600 dark:text-slate-400">Current Due</dt>
                        <dd className="font-mono font-semibold">
                          {inspectSoa?.currentDue ? formatPesoDisplay(inspectSoa.currentDue) : '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between">
                        <dt className="text-slate-600 dark:text-slate-400">Amount Before Due</dt>
                        <dd className="font-mono font-semibold">
                          {inspectRow.amountBeforeDue || inspectSoa?.amountBeforeDue
                            ? formatPesoDisplay(inspectRow.amountBeforeDue || inspectSoa?.amountBeforeDue)
                            : '—'}
                        </dd>
                      </div>
                      <div className="flex justify-between border-t border-indigo-200 pt-1.5 text-sm font-bold dark:border-indigo-800">
                        <dt>Total Due (Encoded)</dt>
                        <dd className="font-mono text-indigo-900 dark:text-indigo-200">
                          {formatPesoDisplay(inspectRow.totalDue)}
                        </dd>
                      </div>
                    </dl>
                  </div>
                </div>
              </div>

              {/* Right: Embedded Attachment Preview */}
              <div className="min-h-0 overflow-auto bg-slate-100/60 p-3 lg:col-span-7 dark:bg-slate-950">
                {inspectRow.link ? (
                  <ScannedBillViewer
                    link={inspectRow.link}
                    title={`${inspectRow.accountNo} · ${inspectRow.month} ${inspectRow.year}`}
                    subtitle={`${inspectRow.payee} — ${formatPesoDisplay(inspectRow.totalDue)}`}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-slate-500">
                    No attachment link recorded for this SOA.
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== MARK PAID ONLINE MODAL ==================== */}
      {markPaidRows && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleConfirmMarkPaid}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                Mark Paid Online ({markPaidRows.length} bill{markPaidRows.length === 1 ? '' : 's'})
              </h3>
              <button type="button" onClick={() => setMarkPaidRows(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            {/* Per-Bill Editable Actual Amount Paid */}
            <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-700 dark:bg-slate-800/60">
              <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                Actual Amount Paid per Bill (Editable if different from Encoded SOA)
              </div>
              {markPaidRows.map((r) => {
                const encoded = parseMoneyNumber(r.totalDue) ?? 0;
                const curVal = actualAmountsByRow[r.rowIndex] ?? '';
                const curNum = parseMoneyNumber(curVal) ?? 0;
                const diff = curNum - encoded;
                return (
                  <div
                    key={r.rowIndex}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-2.5 py-2 text-xs dark:border-slate-700 dark:bg-slate-900"
                  >
                    <div>
                      <div className="font-mono font-semibold">{r.accountNo}</div>
                      <div className="text-[10.5px] text-slate-500">
                        {r.month} {r.year} · Encoded: {formatPesoDisplay(encoded)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      {Math.abs(diff) > 0.009 && (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-900">
                          {diff > 0 ? '+' : ''}
                          {diff.toFixed(2)}
                        </span>
                      )}
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={curVal}
                        onChange={(e) =>
                          setActualAmountsByRow((prev) => ({
                            ...prev,
                            [r.rowIndex]: e.target.value,
                          }))
                        }
                        required
                        className="w-28 rounded-md border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Date Paid
                  </label>
                  <NumericDateInput
                    value={payDate}
                    onChange={setPayDate}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Source Fund
                  </label>
                  <select
                    value={sourceFundPreset}
                    onChange={(e) => setSourceFundPreset(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    {SOURCE_FUND_PRESETS.map((sf) => (
                      <option key={sf} value={sf}>
                        {sf}
                      </option>
                    ))}
                    <option value="__CUSTOM__">Other / Custom Fund…</option>
                  </select>
                </div>
              </div>

              {sourceFundPreset === '__CUSTOM__' && (
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Custom Source Fund Name
                  </label>
                  <input
                    type="text"
                    value={sourceFundCustom}
                    onChange={(e) => setSourceFundCustom(e.target.value)}
                    placeholder="Enter Source Fund…"
                    required
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Transaction Fee (₱)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={txFee}
                    onChange={(e) => setTxFee(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Transfer Fee (₱)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={transferFee}
                    onChange={(e) => setTransferFee(e.target.value)}
                    placeholder="0.00"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Payment Channel
                  </label>
                  <input
                    type="text"
                    value={channelText}
                    onChange={(e) => setChannelText(e.target.value)}
                    placeholder="e.g., GCash, Maya, BDO"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 dark:text-slate-200">
                    Payment Ref / OR (Optional)
                  </label>
                  <input
                    type="text"
                    value={paymentRef}
                    onChange={(e) => setPaymentRef(e.target.value)}
                    placeholder="e.g., Ref #123456"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setMarkPaidRows(null)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !payDate}
                className="rounded-md bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {submitting ? 'Saving…' : 'Confirm Paid Online'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== LOG GL_TRACKER MILESTONE MODAL ==================== */}
      {glModalGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleConfirmLogGl}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Log GL_Tracker Update — {glModalGroup.groupKey}</h3>
              <button type="button" onClick={() => setGlModalGroup(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>

            <div className="mt-3 space-y-3">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold">Date Checked</label>
                  <NumericDateInput
                    value={glDateChecked}
                    onChange={setGlDateChecked}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold">GL Date (Milestone)</label>
                  <NumericDateInput
                    value={glMilestoneDate}
                    onChange={setGlMilestoneDate}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold">GL Accounting Status</label>
                <select
                  value={glStatusPreset}
                  onChange={(e) => setGlStatusPreset(e.target.value)}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                >
                  {GL_STATUS_PRESETS.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                  <option value="__CUSTOM__">Custom GL Status…</option>
                </select>
              </div>
              {glStatusPreset === '__CUSTOM__' && (
                <div>
                  <label className="block text-xs font-semibold">Custom GL Status</label>
                  <input
                    type="text"
                    value={glStatusCustom}
                    onChange={(e) => setGlStatusCustom(e.target.value)}
                    placeholder="Enter exact GL status…"
                    required
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  />
                </div>
              )}
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setGlModalGroup(null)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="rounded-md bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
              >
                {submitting ? 'Saving…' : 'Append GL Milestone'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== TAG REPLENISHED MODAL (SINGLE OR BATCH) ==================== */}
      {repModalGroups && repModalGroups.length > 0 && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <form
            onSubmit={handleConfirmTagReplenished}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">
                Tag Replenished ({repModalGroups.length} RFP{repModalGroups.length === 1 ? '' : 's'})
              </h3>
              <button type="button" onClick={() => setRepModalGroups(null)}>
                <X className="h-4 w-4 text-slate-400" />
              </button>
            </div>
            <div className="mt-2 space-y-1 rounded-lg bg-teal-50 px-3 py-2 text-xs text-teal-900 dark:bg-teal-950/50 dark:text-teal-200">
              <div>
                Combined RFP Total:{' '}
                <strong className="font-mono">
                  {formatPesoDisplay(repModalGroups.reduce((s, g) => s + g.totalAmount, 0))}
                </strong>
              </div>
              <div className="max-h-24 overflow-y-auto font-mono text-[10.5px] opacity-85">
                {repModalGroups
                  .map((g) => {
                    const sf = rfpSourceFundMap[g.groupKey.toLowerCase()];
                    return sf ? `${g.groupKey} [${sf}]` : g.groupKey;
                  })
                  .join(', ')}
              </div>
            </div>

            <div className="mt-3 space-y-3">
              <div>
                <label className="block text-xs font-semibold">Date Funds Received</label>
                <NumericDateInput
                  value={repDateReceived}
                  onChange={setRepDateReceived}
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold">Bank Credit Ref / Remarks (Optional)</label>
                <input
                  type="text"
                  value={repRemarks}
                  onChange={(e) => setRepRemarks(e.target.value)}
                  placeholder="e.g., Credited to BDO payroll account"
                  className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                />
              </div>
            </div>

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRepModalGroups(null)}
                className="rounded-md border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting || !repDateReceived}
                className="rounded-md bg-teal-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
              >
                {submitting
                  ? 'Saving…'
                  : `Confirm ${repModalGroups.length} Replenished`}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
