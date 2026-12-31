import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  Download,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Tag,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  SOA_ACTIVE_TRANSACTION_TYPES,
  SoaRecord,
} from '../types/billing';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  createManualLossSoa,
  formatPesoDisplay,
  parseMoneyNumber,
  setSoaLossStatus,
} from '../services/billingService';
import {
  submitDeskAddManualLoss,
  submitDeskTagSoaLoss,
} from '../services/onlineDeskService';
import { exportRowsToCsv, formatDisplayDate, getTodayIsoDate } from '../utils/billingUi';
import {
  compileSmartSearch,
  matchesSmartSearch,
  normalizeSmartSearchPaste,
  SMART_SEARCH_TOOLTIP,
} from '../utils/smartSearch';
import { NumericDateInput } from './NumericDateInput';

export interface LossSoaDisplayItem {
  soaId: string;
  rowIndex: number;
  type: string;
  accountNo: string;
  payee: string;
  developer: string;
  year: string;
  month: string;
  amount: number;
  lossDate: string;
  lossReason: string;
  lossSourceFund: string;
  lossBy: string;
  isManual: boolean;
  onlinePaymentRowIndex?: number;
  restoreOnlineStatus?: string;
}

export interface EligibleNonBillSoaItem {
  soaId: string;
  rowIndex: number;
  type: string;
  accountNo: string;
  payee: string;
  developer: string;
  year: string;
  month: string;
  amount: number;
  dueDate: string;
  onlinePaymentRowIndex?: number;
  sourceFund?: string;
}

interface OnlineLossesPanelProps {
  mode: 'portal' | 'desk';
  appsScriptUrl: string;
  dbConfig?: DatabaseConfig;
  snapshot?: BillingWorkspaceSnapshot | null;
  deskToken?: string;
  actorUsername: string;
  actorRole?: string;
  canManage: boolean;
  compactMobile?: boolean;
  losses: LossSoaDisplayItem[];
  eligibleNonBillSoas: EligibleNonBillSoaItem[];
  syncing?: boolean;
  onChanged: () => void | Promise<void>;
  onNotice?: (text: string, tone?: 'success' | 'error') => void;
}

const NON_BILL_TYPES = SOA_ACTIVE_TRANSACTION_TYPES.filter((t) => t !== 'Bills');
const LOSS_FUND_PRESETS = ['GCash', 'Rej GCash', 'Maya', 'UnionBank', 'BDO', 'Cash / Other'];

export function OnlineLossesPanel({
  mode,
  appsScriptUrl,
  dbConfig,
  snapshot,
  deskToken,
  actorUsername,
  actorRole = '',
  canManage,
  compactMobile = false,
  losses,
  eligibleNonBillSoas,
  syncing = false,
  onChanged,
  onNotice,
}: OnlineLossesPanelProps) {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Add Manual Loss Modal
  const [showAddModal, setShowAddModal] = useState(false);
  const [mType, setMType] = useState<string>(NON_BILL_TYPES[0] || 'Penalties');
  const [mDate, setMDate] = useState(() => getTodayIsoDate());
  const [mAmount, setMAmount] = useState('');
  const [mFund, setMFund] = useState('GCash');
  const [mDev, setMDev] = useState('');
  const [mPayee, setMPayee] = useState('');
  const [mAccount, setMAccount] = useState('');
  const [mReason, setMReason] = useState('');
  const [savingAdd, setSavingAdd] = useState(false);

  // Tag Existing Non-Bill SOA as Loss Modal
  const [showTagModal, setShowTagModal] = useState(false);
  const [tagSearch, setTagSearch] = useState('');
  const [selectedSoa, setSelectedSoa] = useState<EligibleNonBillSoaItem | null>(null);
  const [tagReason, setTagReason] = useState('');
  const [tagFund, setTagFund] = useState('GCash');
  const [tagDate, setTagDate] = useState(() => getTodayIsoDate());
  const [savingTag, setSavingTag] = useState(false);

  const filteredLosses = useMemo(() => {
    const compiled = compileSmartSearch(search);
    return losses.filter((l) => {
      if (typeFilter !== 'ALL' && l.type.toLowerCase() !== typeFilter.toLowerCase()) return false;
      if (compiled.isEmpty) return true;
      return matchesSmartSearch(compiled, {
        haystack: [
          l.soaId,
          l.type,
          l.accountNo,
          l.payee,
          l.developer,
          l.month,
          l.year,
          l.lossDate,
          l.lossReason,
          l.lossSourceFund,
          l.lossBy,
          l.isManual ? 'manual' : 'tagged soa',
        ].join(' '),
        fields: {
          soa: l.soaId,
          acc: l.accountNo,
          biller: l.payee,
          dev: l.developer,
          type: l.type,
          fund: l.lossSourceFund,
        },
        amount: l.amount,
      });
    });
  }, [losses, typeFilter, search]);

  const totalLossesAmount = useMemo(
    () => Math.round(filteredLosses.reduce((s, l) => s + l.amount, 0) * 100) / 100,
    [filteredLosses]
  );

  const filteredEligible = useMemo(() => {
    const q = tagSearch.trim().toLowerCase();
    if (!q) return eligibleNonBillSoas.slice(0, 60);
    return eligibleNonBillSoas
      .filter((s) =>
        [s.soaId, s.type, s.accountNo, s.payee, s.developer, s.month, s.year]
          .join(' ')
          .toLowerCase()
          .includes(q)
      )
      .slice(0, 60);
  }, [eligibleNonBillSoas, tagSearch]);

  const handleRestore = async (item: LossSoaDisplayItem) => {
    const msg = item.isManual
      ? `Reverse/cancel manual loss ${item.soaId} (${formatPesoDisplay(item.amount)})?`
      : `Restore ${item.soaId} (${item.type} · ${formatPesoDisplay(item.amount)}) back to active SOA queue?`;
    if (!window.confirm(msg)) return;
    setBusyId(item.soaId);
    try {
      if (mode === 'desk' && deskToken) {
        await submitDeskTagSoaLoss(appsScriptUrl, deskToken, {
          soaRowIndex: item.rowIndex,
          soaId: item.soaId,
          isLoss: false,
          onlinePaymentRowIndex: item.onlinePaymentRowIndex,
          restoreOnlineStatus: item.restoreOnlineStatus,
        });
      } else if (dbConfig) {
        await setSoaLossStatus(
          dbConfig,
          snapshot || null,
          { rowIndex: item.rowIndex, soaId: item.soaId, accountNo: item.accountNo, type: item.type },
          false,
          {},
          { username: actorUsername, role: actorRole, moduleSource: 'Online Pay · Losses' }
        );
      }
      onNotice?.(
        item.isManual
          ? `Reversed manual loss ${item.soaId}.`
          : `Restored ${item.soaId} from Losses.`,
        'success'
      );
      await onChanged();
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to reverse loss.', 'error');
    } finally {
      setBusyId(null);
    }
  };

  const handleSubmitManual = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = parseMoneyNumber(mAmount);
    if (amt === null || amt <= 0) {
      onNotice?.('Enter a valid loss amount greater than 0.', 'error');
      return;
    }
    setSavingAdd(true);
    try {
      if (mode === 'desk' && deskToken) {
        await submitDeskAddManualLoss(appsScriptUrl, deskToken, {
          type: mType,
          lossDate: mDate || getTodayIsoDate(),
          amount: amt,
          developer: mDev.trim(),
          payee: mPayee.trim(),
          accountNo: mAccount.trim(),
          lossSourceFund: mFund.trim(),
          lossReason: mReason.trim(),
        });
      } else if (dbConfig) {
        await createManualLossSoa(
          dbConfig,
          snapshot || null,
          {
            type: mType,
            lossDate: mDate || getTodayIsoDate(),
            amount: amt,
            developer: mDev.trim(),
            payee: mPayee.trim(),
            accountNo: mAccount.trim(),
            sourceFund: mFund.trim(),
            reason: mReason.trim(),
          },
          { username: actorUsername, role: actorRole, moduleSource: 'Online Pay · Losses' }
        );
      }
      setShowAddModal(false);
      setMAmount('');
      setMDev('');
      setMPayee('');
      setMAccount('');
      setMReason('');
      onNotice?.(`Added Manual Loss (${mType} · ${formatPesoDisplay(amt)}).`, 'success');
      await onChanged();
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to save manual loss.', 'error');
    } finally {
      setSavingAdd(false);
    }
  };

  const handleSubmitTagExisting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSoa) return;
    setSavingTag(true);
    try {
      if (mode === 'desk' && deskToken) {
        await submitDeskTagSoaLoss(appsScriptUrl, deskToken, {
          soaRowIndex: selectedSoa.rowIndex,
          soaId: selectedSoa.soaId,
          isLoss: true,
          lossDate: tagDate || getTodayIsoDate(),
          lossReason: tagReason.trim() || `Non-Bill ${selectedSoa.type} Loss`,
          lossSourceFund: tagFund.trim() || selectedSoa.sourceFund || '',
          onlinePaymentRowIndex: selectedSoa.onlinePaymentRowIndex,
        });
      } else if (dbConfig) {
        await setSoaLossStatus(
          dbConfig,
          snapshot || null,
          {
            rowIndex: selectedSoa.rowIndex,
            soaId: selectedSoa.soaId,
            accountNo: selectedSoa.accountNo,
            type: selectedSoa.type,
          },
          true,
          {
            lossDate: tagDate || getTodayIsoDate(),
            reason: tagReason.trim() || `Non-Bill ${selectedSoa.type} Loss`,
            sourceFund: tagFund.trim() || selectedSoa.sourceFund || '',
          },
          { username: actorUsername, role: actorRole, moduleSource: 'Online Pay · Losses' }
        );
      }
      setShowTagModal(false);
      setSelectedSoa(null);
      setTagReason('');
      onNotice?.(
        `Tagged ${selectedSoa.soaId} (${selectedSoa.type} · ${formatPesoDisplay(selectedSoa.amount)}) as Loss.`,
        'success'
      );
      await onChanged();
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to tag SOA as loss.', 'error');
    } finally {
      setSavingTag(false);
    }
  };

  const handleExportCsv = () => {
    exportRowsToCsv(
      `Online_Losses_${getTodayIsoDate()}.csv`,
      [
        'SOA ID',
        'Origin',
        'Loss Date',
        'Type',
        'Developer',
        'Payee',
        'Account No',
        'Source Fund',
        'Amount',
        'Reason',
        'Tagged By',
      ],
      filteredLosses.map((l) => [
        l.soaId,
        l.isManual ? 'Manual Loss SOA' : 'Tagged Non-Bill SOA',
        l.lossDate,
        l.type,
        l.developer,
        l.payee,
        l.accountNo,
        l.lossSourceFund,
        l.amount.toFixed(2),
        l.lossReason,
        l.lossBy,
      ])
    );
  };

  return (
    <div className="space-y-3">
      {/* Header / KPI Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-rose-200 bg-rose-50/70 p-3.5 dark:border-rose-900/60 dark:bg-rose-950/30">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-950/80 dark:text-rose-300">
            <AlertOctagon className="h-4 w-4" />
          </span>
          <div>
            <div className="text-[10.5px] font-bold uppercase tracking-wide text-rose-800 dark:text-rose-300">
              Total Online Losses ({filteredLosses.length})
            </div>
            <div className="font-mono text-xl font-bold tabular-nums text-rose-900 dark:text-rose-200">
              {formatPesoDisplay(totalLossesAmount)}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canManage && (
            <>
              <button
                type="button"
                onClick={() => {
                  setSelectedSoa(null);
                  setTagSearch('');
                  setTagReason('');
                  setTagDate(getTodayIsoDate());
                  setShowTagModal(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-rose-800 hover:bg-rose-50 dark:border-rose-800 dark:bg-slate-900 dark:text-rose-300"
              >
                <Tag className="h-3.5 w-3.5" />
                Tag Non-Bill SOA
              </button>
              <button
                type="button"
                onClick={() => {
                  setMDate(getTodayIsoDate());
                  setShowAddModal(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-rose-700 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-rose-800"
              >
                <Plus className="h-3.5 w-3.5" />
                Add Manual Loss
              </button>
            </>
          )}
          {!compactMobile && (
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredLosses.length === 0}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </button>
          )}
          <button
            type="button"
            onClick={() => void onChanged()}
            disabled={syncing}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            title="Refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-2.5 dark:border-slate-700 dark:bg-[#222932]">
        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-md border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
        >
          <option value="ALL">All Types</option>
          {NON_BILL_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <div className="relative min-w-[160px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onPaste={(e) => {
              const norm = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
              if (norm) {
                e.preventDefault();
                setSearch(norm);
              }
            }}
            title={SMART_SEARCH_TOOLTIP}
            placeholder="Smart search: payee, account, reason, >100…"
            className="w-full rounded-md border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-7 text-xs text-slate-900 focus:border-rose-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Losses List (Mobile Cards vs Desktop Table) */}
      {filteredLosses.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-[#222932] dark:text-slate-400">
          No active losses recorded. Use <strong>Tag Non-Bill SOA</strong> or{' '}
          <strong>Add Manual Loss</strong> to log one (all reversible).
        </div>
      ) : compactMobile ? (
        <div className="space-y-2">
          {filteredLosses.map((l) => (
            <div
              key={l.soaId}
              className="rounded-2xl border border-slate-200 bg-white p-3 text-xs dark:border-slate-700 dark:bg-[#222932]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                      {l.type}
                    </span>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {l.isManual ? 'Manual' : 'SOA'}
                    </span>
                  </div>
                  <div className="mt-1 truncate font-semibold text-slate-900 dark:text-white">
                    {l.payee || l.accountNo || l.soaId}
                  </div>
                  <div className="mt-0.5 font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                    {l.lossDate ? formatDisplayDate(l.lossDate) : '—'}
                    {l.lossSourceFund ? ` · ${l.lossSourceFund}` : ''}
                    {l.accountNo ? ` · ${l.accountNo}` : ''}
                  </div>
                  {l.lossReason && (
                    <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                      {l.lossReason}
                    </div>
                  )}
                </div>
                <div className="shrink-0 text-right">
                  <div className="font-mono text-sm font-bold tabular-nums text-rose-700 dark:text-rose-300">
                    {formatPesoDisplay(l.amount)}
                  </div>
                  {canManage && (
                    <button
                      type="button"
                      disabled={busyId === l.soaId}
                      onClick={() => void handleRestore(l)}
                      className="mt-1.5 inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                    >
                      <RotateCcw className="h-3 w-3" />
                      {l.isManual ? 'Reverse' : 'Restore'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-[#222932]">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-[#1A2028] dark:text-slate-300">
              <tr>
                <th className="px-3 py-2.5">Date</th>
                <th className="px-3 py-2.5">Type / Origin</th>
                <th className="px-3 py-2.5">Developer &amp; Payee</th>
                <th className="px-3 py-2.5">Account / SOA ID</th>
                <th className="px-3 py-2.5">Source Fund</th>
                <th className="px-3 py-2.5 text-right">Amount</th>
                <th className="px-3 py-2.5">Reason</th>
                {canManage && <th className="px-3 py-2.5 text-right">Action</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filteredLosses.map((l) => (
                <tr key={l.soaId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-slate-700 dark:text-slate-200">
                    {l.lossDate ? formatDisplayDate(l.lossDate) : '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2">
                    <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 dark:bg-rose-950/60 dark:text-rose-300">
                      {l.type}
                    </span>
                    <span className="ml-1 text-[10px] text-slate-400">
                      {l.isManual ? 'Manual' : 'SOA'}
                    </span>
                  </td>
                  <td className="px-3 py-2">
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {l.payee || '—'}
                    </div>
                    <div className="text-[10.5px] text-slate-500">{l.developer || '—'}</div>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                    <div>{l.accountNo || '—'}</div>
                    <div className="text-[10px] text-slate-400">{l.soaId}</div>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-slate-700 dark:text-slate-300">
                    {l.lossSourceFund || '—'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-bold tabular-nums text-rose-700 dark:text-rose-300">
                    {formatPesoDisplay(l.amount)}
                  </td>
                  <td className="max-w-[260px] whitespace-normal break-words px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                    {l.lossReason || '—'}
                  </td>
                  {canManage && (
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      <button
                        type="button"
                        disabled={busyId === l.soaId}
                        onClick={() => void handleRestore(l)}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        <RotateCcw className="h-3 w-3" />
                        {l.isManual ? 'Reverse' : 'Restore'}
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ADD MANUAL LOSS MODAL (writes to SOA sheet) */}
      {showAddModal && canManage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingAdd) setShowAddModal(false);
          }}
        >
          <form
            onSubmit={handleSubmitManual}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-[#222932]"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-700">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Add Manual Loss (SOA)
              </h2>
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs">
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Loss Type (SOA Type) *
                  </label>
                  <select
                    value={mType}
                    onChange={(e) => setMType(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  >
                    {NON_BILL_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Date *
                  </label>
                  <NumericDateInput
                    value={mDate}
                    onChange={setMDate}
                    aria-label="Loss date"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Amount (₱) *
                  </label>
                  <input
                    type="text"
                    required
                    value={mAmount}
                    onChange={(e) => setMAmount(e.target.value)}
                    placeholder="e.g. 250.00"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Source Fund
                  </label>
                  <select
                    value={mFund}
                    onChange={(e) => setMFund(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  >
                    {LOSS_FUND_PRESETS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Developer (Optional)
                  </label>
                  <input
                    type="text"
                    value={mDev}
                    onChange={(e) => setMDev(e.target.value)}
                    placeholder="e.g. ALC"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                    Account No (Optional)
                  </label>
                  <input
                    type="text"
                    value={mAccount}
                    onChange={(e) => setMAccount(e.target.value)}
                    placeholder="e.g. 202-42-0075"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                  />
                </div>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                  Payee / Particulars
                </label>
                <input
                  type="text"
                  value={mPayee}
                  onChange={(e) => setMPayee(e.target.value)}
                  placeholder="e.g. GCash fee / Penalty not reimbursable"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-700 dark:text-slate-300">
                  Reason / Remarks
                </label>
                <input
                  type="text"
                  value={mReason}
                  onChange={(e) => setMReason(e.target.value)}
                  placeholder="Why this is logged as a loss"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-800 dark:text-white"
                />
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                disabled={savingAdd}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingAdd}
                className="rounded-lg bg-rose-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                {savingAdd ? 'Saving…' : 'Save Loss SOA'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TAG EXISTING NON-BILL SOA AS LOSS MODAL */}
      {showTagModal && canManage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !savingTag) setShowTagModal(false);
          }}
        >
          <form
            onSubmit={handleSubmitTagExisting}
            className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-700 dark:bg-[#222932]"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-700">
              <h2 className="text-sm font-bold text-slate-900 dark:text-white">
                Tag Non-Bill SOA as Loss
              </h2>
              <button
                type="button"
                onClick={() => setShowTagModal(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-3 space-y-2.5 overflow-y-auto text-xs">
              <input
                type="text"
                value={tagSearch}
                onChange={(e) => setTagSearch(e.target.value)}
                placeholder="Search Non-Bill SOA by account, payee, type, SOA ID…"
                className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-900"
              />
              <div className="max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-700">
                {filteredEligible.length === 0 ? (
                  <div className="p-4 text-center text-slate-400">
                    No eligible Non-Bill SOAs found.
                  </div>
                ) : (
                  filteredEligible.map((s) => {
                    const isPicked = selectedSoa?.soaId === s.soaId;
                    return (
                      <button
                        key={s.soaId}
                        type="button"
                        onClick={() => {
                          setSelectedSoa(s);
                          if (s.sourceFund) setTagFund(s.sourceFund);
                        }}
                        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors ${
                          isPicked
                            ? 'bg-rose-50 dark:bg-rose-950/50'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                              {s.type}
                            </span>
                            <span className="truncate font-semibold text-slate-900 dark:text-white">
                              {s.payee || s.accountNo}
                            </span>
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                            {s.accountNo} · {s.month} {s.year} · {s.soaId}
                          </div>
                        </div>
                        <div className="shrink-0 font-mono font-bold text-rose-700 dark:text-rose-300">
                          {formatPesoDisplay(s.amount)}
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {selectedSoa && (
                <div className="space-y-2.5 rounded-xl border border-rose-200 bg-rose-50/50 p-3 dark:border-rose-900/60 dark:bg-rose-950/20">
                  <div className="font-semibold text-rose-900 dark:text-rose-200">
                    Selected: {selectedSoa.type} · {selectedSoa.accountNo} ·{' '}
                    {formatPesoDisplay(selectedSoa.amount)}
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="mb-1 block font-semibold">Loss Date</label>
                      <NumericDateInput
                        value={tagDate}
                        onChange={setTagDate}
                        aria-label="Loss tag date"
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs dark:border-slate-600 dark:bg-slate-800"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-semibold">Source Fund</label>
                      <select
                        value={tagFund}
                        onChange={(e) => setTagFund(e.target.value)}
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-800"
                      >
                        {LOSS_FUND_PRESETS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold">Reason / Remarks</label>
                    <input
                      type="text"
                      value={tagReason}
                      onChange={(e) => setTagReason(e.target.value)}
                      placeholder="e.g. Penalty absorbed / not reimbursable"
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800"
                    />
                  </div>
                </div>
              )}
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowTagModal(false)}
                disabled={savingTag}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingTag || !selectedSoa}
                className="rounded-lg bg-rose-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-40"
              >
                {savingTag ? 'Tagging…' : 'Tag as Loss'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
