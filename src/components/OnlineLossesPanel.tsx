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
  initialEligibleSearch?: string;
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
  initialEligibleSearch = '',
  onChanged,
  onNotice,
}: OnlineLossesPanelProps) {
  // Active Losses filter state
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState('ALL');
  const [busyId, setBusyId] = useState<string | null>(null);

  // Inline Eligible Non-Bill SOAs selection & tagging state (Main Portal canManage only)
  const [eligSearch, setEligSearch] = useState(initialEligibleSearch);
  const [eligTypeFilter, setEligTypeFilter] = useState('ALL');
  const [selectedEligIds, setSelectedEligIds] = useState<Set<string>>(() => new Set());
  const [tagDate, setTagDate] = useState(() => getTodayIsoDate());
  const [tagFund, setTagFund] = useState('GCash');
  const [tagReason, setTagReason] = useState('');
  const [savingTag, setSavingTag] = useState(false);

  // Add Manual Loss Modal (writes to SOA sheet)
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
    const compiled = compileSmartSearch(eligSearch);
    return eligibleNonBillSoas.filter((s) => {
      if (eligTypeFilter !== 'ALL' && s.type.toLowerCase() !== eligTypeFilter.toLowerCase()) {
        return false;
      }
      if (compiled.isEmpty) return true;
      return matchesSmartSearch(compiled, {
        haystack: [
          s.soaId,
          s.type,
          s.accountNo,
          s.payee,
          s.developer,
          s.month,
          s.year,
          s.dueDate,
          s.sourceFund || '',
        ].join(' '),
        fields: {
          soa: s.soaId,
          acc: s.accountNo,
          biller: s.payee,
          dev: s.developer,
          type: s.type,
          fund: s.sourceFund || '',
        },
        amount: s.amount,
      });
    });
  }, [eligibleNonBillSoas, eligTypeFilter, eligSearch]);

  const selectedEligItems = useMemo(
    () => filteredEligible.filter((s) => selectedEligIds.has(s.soaId)),
    [filteredEligible, selectedEligIds]
  );

  const tagItemsAsLoss = async (items: EligibleNonBillSoaItem[]) => {
    if (!canManage || items.length === 0) return;
    setSavingTag(true);
    try {
      let tagged = 0;
      for (const s of items) {
        if (mode === 'desk' && deskToken) {
          await submitDeskTagSoaLoss(appsScriptUrl, deskToken, {
            soaRowIndex: s.rowIndex,
            soaId: s.soaId,
            isLoss: true,
            lossDate: tagDate || getTodayIsoDate(),
            lossReason: tagReason.trim() || `Non-Bill ${s.type} Loss`,
            lossSourceFund: tagFund.trim() || s.sourceFund || '',
            onlinePaymentRowIndex: s.onlinePaymentRowIndex,
          });
        } else if (dbConfig) {
          await setSoaLossStatus(
            dbConfig,
            snapshot || null,
            {
              rowIndex: s.rowIndex,
              soaId: s.soaId,
              accountNo: s.accountNo,
              type: s.type,
            },
            true,
            {
              lossDate: tagDate || getTodayIsoDate(),
              reason: tagReason.trim() || `Non-Bill ${s.type} Loss`,
              sourceFund: tagFund.trim() || s.sourceFund || '',
            },
            { username: actorUsername, role: actorRole, moduleSource: 'Online Pay · Losses' }
          );
        }
        tagged += 1;
      }
      setSelectedEligIds(new Set());
      setTagReason('');
      const sumAmt = items.reduce((acc, x) => acc + x.amount, 0);
      onNotice?.(
        `Tagged ${tagged} Non-Bill SOA${tagged === 1 ? '' : 's'} (${formatPesoDisplay(sumAmt)}) as Loss.`,
        'success'
      );
      await onChanged();
    } catch (err) {
      onNotice?.(err instanceof Error ? err.message : 'Unable to tag SOA as loss.', 'error');
    } finally {
      setSavingTag(false);
    }
  };

  const handleRestore = async (item: LossSoaDisplayItem) => {
    if (!canManage) return;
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
    if (!canManage) return;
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

  const allEligSelected =
    filteredEligible.length > 0 &&
    filteredEligible.every((s) => selectedEligIds.has(s.soaId));

  return (
    <div className="space-y-4">
      {/* Header / KPI Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-rose-200 bg-rose-50/70 p-3.5 dark:border-rose-900/60 dark:bg-rose-950/30">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-rose-100 text-rose-700 dark:bg-rose-950/80 dark:text-rose-300">
            <AlertOctagon className="h-4 w-4" />
          </span>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-[10.5px] font-bold uppercase tracking-wide text-rose-800 dark:text-rose-300">
                Total Online Losses ({filteredLosses.length})
              </span>
              {!canManage && (
                <span className="rounded bg-white/80 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  View Only
                </span>
              )}
            </div>
            <div className="font-mono text-xl font-bold tabular-nums text-rose-900 dark:text-rose-200">
              {formatPesoDisplay(totalLossesAmount)}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {canManage && (
            <button
              type="button"
              onClick={() => {
                setMDate(getTodayIsoDate());
                setShowAddModal(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Manual Loss
            </button>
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

      {/* SECTION 1 (Main Portal Manage Only): Inline Selectable Table of Eligible Non-Bill SOAs */}
      {canManage && !compactMobile && (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:border-slate-700 dark:bg-[#222932]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-slate-700 dark:bg-[#1A2028]">
            <div>
              <h3 className="text-xs font-bold text-slate-900 dark:text-white">
                Eligible Non-Bill SOAs to Tag as Loss ({filteredEligible.length})
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Select one or more Non-Bill SOAs (Penalties, Surcharge, Fees, LBC) and tag them directly — no popup needed.
              </p>
            </div>
            {selectedEligItems.length > 0 && (
              <button
                type="button"
                disabled={savingTag}
                onClick={() => void tagItemsAsLoss(selectedEligItems)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
              >
                <Tag className="h-3.5 w-3.5" />
                {savingTag
                  ? 'Tagging…'
                  : `Tag Selected (${selectedEligItems.length} · ${formatPesoDisplay(
                      selectedEligItems.reduce((s, x) => s + x.amount, 0)
                    )})`}
              </button>
            )}
          </div>

          {/* Inline Tagging Controls + Search */}
          <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 bg-white px-3.5 py-2 text-xs dark:border-slate-800 dark:bg-[#222932]">
            <select
              value={eligTypeFilter}
              onChange={(e) => setEligTypeFilter(e.target.value)}
              className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
            >
              <option value="ALL">All Non-Bill Types</option>
              {NON_BILL_TYPES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={eligSearch}
                onChange={(e) => setEligSearch(e.target.value)}
                onPaste={(e) => {
                  const norm = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                  if (norm) {
                    e.preventDefault();
                    setEligSearch(norm);
                  }
                }}
                title={SMART_SEARCH_TOOLTIP}
                placeholder="Search eligible Non-Bill SOAs (account, payee, type, SOA ID)…"
                className="w-full rounded-md border border-slate-200 bg-slate-50 py-1 pl-8 pr-7 text-xs text-slate-900 focus:border-rose-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
              {eligSearch && (
                <button
                  type="button"
                  onClick={() => setEligSearch('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 border-l border-slate-200 pl-2 dark:border-slate-700">
              <NumericDateInput
                value={tagDate}
                onChange={setTagDate}
                aria-label="Loss tag date"
                className="w-[116px] rounded border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-800"
              />
              <select
                value={tagFund}
                onChange={(e) => setTagFund(e.target.value)}
                aria-label="Loss source fund"
                className="rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium dark:border-slate-700 dark:bg-slate-800"
              >
                {LOSS_FUND_PRESETS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={tagReason}
                onChange={(e) => setTagReason(e.target.value)}
                placeholder="Reason (optional)"
                className="w-40 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
          </div>

          <div className="max-h-64 overflow-auto">
            {filteredEligible.length === 0 ? (
              <div className="px-4 py-6 text-center text-xs text-slate-400">
                No eligible un-RFP&apos;d Non-Bill SOAs match your filter.
              </div>
            ) : (
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50 text-[10.5px] font-semibold uppercase tracking-wide text-slate-500 dark:border-slate-700 dark:bg-[#1A2028] dark:text-slate-300">
                  <tr>
                    <th className="w-8 px-3 py-2 text-center">
                      <input
                        type="checkbox"
                        checked={allEligSelected}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedEligIds(new Set(filteredEligible.map((x) => x.soaId)));
                          } else {
                            setSelectedEligIds(new Set());
                          }
                        }}
                      />
                    </th>
                    <th className="px-3 py-2">Type</th>
                    <th className="px-3 py-2">Developer &amp; Payee</th>
                    <th className="px-3 py-2">Account / SOA ID</th>
                    <th className="px-3 py-2">Period</th>
                    <th className="px-3 py-2 text-right">Amount</th>
                    <th className="px-3 py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredEligible.map((s) => {
                    const checked = selectedEligIds.has(s.soaId);
                    return (
                      <tr
                        key={s.soaId}
                        className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 ${
                          checked ? 'bg-rose-50/40 dark:bg-rose-950/20' : ''
                        }`}
                      >
                        <td className="px-3 py-2 text-center">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              setSelectedEligIds((prev) => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(s.soaId);
                                else next.delete(s.soaId);
                                return next;
                              });
                            }}
                          />
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 dark:bg-amber-950/60 dark:text-amber-300">
                            {s.type}
                          </span>
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-semibold text-slate-900 dark:text-white">
                            {s.payee || '—'}
                          </div>
                          <div className="text-[10.5px] text-slate-500">{s.developer || '—'}</div>
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-700 dark:text-slate-300">
                          <div>{s.accountNo || '—'}</div>
                          <div className="text-[10px] text-slate-400">{s.soaId}</div>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-[11px] text-slate-600 dark:text-slate-300">
                          {s.month} {s.year}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                          {formatPesoDisplay(s.amount)}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          <button
                            type="button"
                            disabled={savingTag}
                            onClick={() => void tagItemsAsLoss([s])}
                            className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-40 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                          >
                            <Tag className="h-3 w-3" />
                            Tag Loss
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* SECTION 2: Active Losses Filter Bar & Table / Mobile Cards */}
      <div className="space-y-2.5">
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
              placeholder="Smart search active losses: payee, account, reason, >100…"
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

        {filteredLosses.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 dark:border-slate-700 dark:bg-[#222932] dark:text-slate-400">
            {canManage
              ? 'No active losses recorded yet. Select Non-Bill SOAs above or click Add Manual Loss.'
              : 'No active losses recorded.'}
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
      </div>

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
    </div>
  );
}
