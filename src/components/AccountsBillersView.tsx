import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Building2,
  CalendarClock,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Hash,
  History,
  Link2,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  X,
} from 'lucide-react';
import {
  appendAccountSnapshot,
  appendAccountStatus,
  appendAccountUsage,
  createMasterAccount,
  generateNextAccntId,
  generateNextBillerId,
  fetchBillingWorkspaceSnapshot,
  invalidateLookupSessionCache,
  matchesAccountAwareQuery,
  saveBillerRecord,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  BillerRecord,
  BillingWorkspaceSnapshot,
  MasterAccountRecord,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import { formatDisplayDate } from '../utils/billingUi';
import { normalizeSmartSearchPaste, SMART_SEARCH_TOOLTIP } from '../utils/smartSearch';
import { NumericDateInput } from './NumericDateInput';
import { ToastBanner } from './ToastBanner';

interface AccountsBillersViewProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  canEdit: boolean;
  canViewAccounts?: boolean;
  canViewBillers?: boolean;
  canEditBillers?: boolean;
  canOpenAdminMigration: boolean;
  onOpenAccountLedger: (accountNo: string) => void;
  onOpenAdminMigration: () => void;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
}

const ACCOUNT_STATUS_OPTIONS = ['ACTIVE', 'INACTIVE', 'DISCONNECTED', 'TERMINATED', 'TRANSFERRED'] as const;
const PAY_TYPE_OPTIONS = ['Online', 'Cheque', 'Cheque-URGENT', 'Online - GCash to Site'] as const;
const RFP_FORMAT_OPTIONS = ['Electricity', 'Water', 'Streetlights'] as const;
const SME_TYPE_OPTIONS = [
  'SME COMPANY USE ELECTRICITY',
  'SME COMPANY USE WATER',
  'SME STREETLIGHTS',
] as const;
const UTILITY_TYPE_OPTIONS = ['POWER', 'WATER', 'TELCO', 'OTHER'] as const;

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function statusPillClasses(status: string): string {
  const s = (status || '').toUpperCase();
  if (s === 'ACTIVE') return 'bg-emerald-100 text-emerald-800 border-emerald-200';
  if (s === 'TERMINATED' || s === 'DISCONNECTED') return 'bg-red-100 text-red-800 border-red-200';
  if (s === 'TRANSFERRED') return 'bg-amber-100 text-amber-800 border-amber-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
}

function utilityTypeBadgeClasses(type: string): string {
  const t = (type || '').toUpperCase();
  if (t === 'WATER') return 'bg-sky-100 text-sky-800 border-sky-200';
  if (t === 'POWER') return 'bg-amber-100 text-amber-800 border-amber-200';
  return 'bg-slate-100 text-slate-700 border-slate-200';
}

export function AccountsBillersView({
  currentUser,
  dbConfig,
  canEdit,
  canViewAccounts = true,
  canViewBillers = true,
  canEditBillers,
  canOpenAdminMigration,
  onOpenAccountLedger,
  onOpenAdminMigration,
  onRequestConfirm,
}: AccountsBillersViewProps) {
  const effectiveCanEditBillers = typeof canEditBillers === 'boolean' ? canEditBillers : canEdit;
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const setToast = (msg: { id?: number; tone: 'success' | 'error'; text: string } | null) => {
    if (!msg) {
      setToastMessage(null);
      setErrorMessage(null);
      return;
    }
    if (msg.tone === 'error') {
      setErrorMessage(msg.text);
    } else {
      setErrorMessage(null);
      setToastMessage(msg.text);
    }
  };

  const [activeSubTab, setActiveSubTab] = useState<'accounts' | 'billers'>('accounts');

  // Accounts filters
  const [accountSearch, setAccountSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [devFilter, setDevFilter] = useState<string>('ALL');
  const [renamedOnly, setRenamedOnly] = useState(false);
  const [selectedAccntId, setSelectedAccntId] = useState<string>('');

  // Inline Usage & Status update forms
  const [showAddUsage, setShowAddUsage] = useState(false);
  const [usageDate, setUsageDate] = useState(todayIso);
  const [usageText, setUsageText] = useState('');
  const [usageLocation, setUsageLocation] = useState('');

  const [showAddStatus, setShowAddStatus] = useState(false);
  const [statusDate, setStatusDate] = useState(todayIso);
  const [statusNext, setStatusNext] = useState<string>('ACTIVE');
  const [statusRemarks, setStatusRemarks] = useState('');

  // Add / Edit / Rename Account modal
  const [accountModalMode, setAccountModalMode] = useState<'create' | 'edit' | 'rename' | null>(null);
  const [accForm, setAccForm] = useState({
    date: todayIso(),
    accntId: '',
    type: 'POWER',
    group: 'Company Use Electricity',
    area: '',
    site: '',
    smeType: 'SME COMPANY USE ELECTRICITY',
    location: '',
    biller: '',
    modifier: '',
    accountNo: '',
    accountNoAlt: '',
    usedFor: '',
    status: 'ACTIVE',
    reason: '',
  });

  // Billers state
  const [billerSearch, setBillerSearch] = useState('');
  const [editingBiller, setEditingBiller] = useState<{
    rowIndex?: number;
    billerId: string;
    billerCode: string;
    billerName: string;
    legalPayeeName: string;
    utilityType: string;
    defaultPayType: string;
    defaultRfpFormat: string;
    aliasesText: string;
    paymentNotes: string;
    status: string;
  } | null>(null);

  const loadData = useCallback(
    async (forceRefresh = false) => {
      setIsLoading(true);
      try {
        if (forceRefresh) invalidateLookupSessionCache();
        const snap = await fetchBillingWorkspaceSnapshot(dbConfig, undefined, { forceRefresh });
        setSnapshot(snap);
      } catch (err) {
        setToast({
          id: Date.now(),
          tone: 'error',
          text: err instanceof Error ? err.message : 'Failed to load Accounts & Billers data.',
        });
      } finally {
        setIsLoading(false);
      }
    },
    [dbConfig]
  );

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  const masterAccounts = snapshot?.masterAccounts || [];
  const billers = snapshot?.billers || [];
  const siteLookups = snapshot?.siteLookups || [];

  const filteredAccounts = useMemo(() => {
    const q = accountSearch.trim().toLowerCase();
    return masterAccounts.filter((acc) => {
      if (statusFilter !== 'ALL' && acc.currentStatus !== statusFilter) return false;
      if (typeFilter !== 'ALL' && acc.utilityType !== typeFilter) return false;
      if (devFilter !== 'ALL' && acc.developer.toUpperCase() !== devFilter) return false;
      if (renamedOnly && !acc.hasAccountNumberChange) return false;
      if (!q) return true;
      const haystack = [
        acc.accntId,
        acc.currentAccountNo,
        acc.currentAccountNoAlt,
        ...acc.linkedAccountNos,
        ...(acc.previousAccountNos || []),
        acc.biller,
        acc.site,
        acc.developer,
        acc.group,
        acc.currentUsedFor,
        acc.modifier,
      ].join(' ');
      return matchesAccountAwareQuery(
        haystack,
        [acc.currentAccountNo, acc.currentAccountNoAlt, ...acc.linkedAccountNos],
        q,
        snapshot,
        {
          fields: {
            acc: [acc.currentAccountNo, acc.currentAccountNoAlt, ...acc.linkedAccountNos].filter(Boolean).join(' '),
            biller: acc.biller,
            site: acc.site,
            dev: acc.developer,
            sme: acc.smeType,
            status: acc.currentStatus,
            type: acc.utilityType,
          },
          flags: {
            can: Boolean((acc.currentAccountNoAlt || '').trim()),
          },
        }
      );
    });
  }, [masterAccounts, snapshot, accountSearch, statusFilter, typeFilter, devFilter, renamedOnly]);

  const selectedAccount: MasterAccountRecord | null = useMemo(() => {
    if (selectedAccntId) {
      const found = masterAccounts.find((a) => a.accntId === selectedAccntId);
      if (found) return found;
    }
    return filteredAccounts[0] || null;
  }, [masterAccounts, filteredAccounts, selectedAccntId]);

  const billerAccountCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const acc of masterAccounts) {
      if (acc.currentStatus !== 'ACTIVE') continue;
      const k = acc.biller.trim().toLowerCase();
      if (k) m.set(k, (m.get(k) || 0) + 1);
    }
    return m;
  }, [masterAccounts]);

  const filteredBillers = useMemo(() => {
    const q = billerSearch.trim().toLowerCase();
    if (!q) return billers;
    return billers.filter((b) =>
      [b.billerId, b.billerCode, b.billerName, b.legalPayeeName, b.utilityType, b.defaultPayType, ...b.aliases]
        .join(' ')
        .toLowerCase()
        .includes(q)
    );
  }, [billers, billerSearch]);

  const openCreateAccountModal = () => {
    setAccForm({
      date: todayIso(),
      accntId: generateNextAccntId(masterAccounts),
      type: 'POWER',
      group: 'Company Use Electricity',
      area: '',
      site: siteLookups[0]?.siteCode || '',
      smeType: 'SME COMPANY USE ELECTRICITY',
      location: '',
      biller: billers[0]?.billerName || '',
      modifier: '',
      accountNo: '',
      accountNoAlt: '',
      usedFor: '',
      status: 'ACTIVE',
      reason: 'Initial registration',
    });
    setAccountModalMode('create');
  };

  const openEditOrRenameAccountModal = (acc: MasterAccountRecord, mode: 'edit' | 'rename') => {
    setAccForm({
      date: todayIso(),
      accntId: acc.accntId,
      type: acc.utilityType || 'POWER',
      group: acc.group || '',
      area: acc.area || '',
      site: acc.site || '',
      smeType: acc.smeType || 'SME COMPANY USE ELECTRICITY',
      location: acc.currentLocation || '',
      biller: acc.biller || '',
      modifier: acc.modifier || '',
      accountNo: mode === 'rename' ? '' : acc.currentAccountNo,
      accountNoAlt: mode === 'rename' ? acc.currentAccountNo : acc.currentAccountNoAlt,
      usedFor: acc.currentUsedFor || '',
      status: acc.currentStatus || 'ACTIVE',
      reason: mode === 'rename' ? `Reissued from ${acc.currentAccountNo}` : 'Profile update',
    });
    setAccountModalMode(mode);
  };

  const handleSaveAccountModal = async () => {
    if (!accForm.accountNo.trim()) {
      setToast({ id: Date.now(), tone: 'error', text: 'Account No. is required.' });
      return;
    }
    if (!accForm.biller.trim()) {
      setToast({ id: Date.now(), tone: 'error', text: 'Biller is required.' });
      return;
    }
    setIsSaving(true);
    try {
      if (accountModalMode === 'create') {
        await createMasterAccount(dbConfig, {
          date: accForm.date,
          accntId: accForm.accntId,
          type: accForm.type,
          group: accForm.group,
          area: accForm.area,
          site: accForm.site,
          smeType: accForm.smeType,
          biller: accForm.biller,
          modifier: accForm.modifier,
          accountNo: accForm.accountNo,
          accountNoAlt: accForm.accountNoAlt,
          usedFor: accForm.usedFor,
          location: accForm.location,
          status: accForm.status,
          remarks: accForm.reason,
          actorUsername: currentUser.username,
          actorRole: currentUser.accessLevel,
        });
        setSelectedAccntId(accForm.accntId);
        setToast({
          id: Date.now(),
          tone: 'success',
          text: `Registered ${accForm.accntId} (${accForm.accountNo}) across LUT_Accnts, Usage, and Status.`,
        });
      } else {
        await appendAccountSnapshot(dbConfig, {
          date: accForm.date,
          accntId: accForm.accntId,
          type: accForm.type,
          group: accForm.group,
          area: accForm.area,
          site: accForm.site,
          smeType: accForm.smeType,
          biller: accForm.biller,
          modifier: accForm.modifier,
          accountNo: accForm.accountNo,
          accountNoAlt: accForm.accountNoAlt,
          status: accForm.status,
          summary:
            accountModalMode === 'rename'
              ? `Changed AccountNo for ${accForm.accntId} -> ${accForm.accountNo} (${accForm.reason || 'Reissued'})`
              : `Updated profile snapshot for ${accForm.accntId}`,
          actorUsername: currentUser.username,
          actorRole: currentUser.accessLevel,
        });
        setToast({
          id: Date.now(),
          tone: 'success',
          text:
            accountModalMode === 'rename'
              ? `Appended new Account No. ${accForm.accountNo} under ${accForm.accntId}. Past history remains linked.`
              : `Saved new dated profile snapshot for ${accForm.accntId}.`,
        });
      }
      setAccountModalMode(null);
      await loadData(true);
    } catch (err) {
      setToast({
        id: Date.now(),
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to save account.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveUsage = async () => {
    if (!selectedAccount || (!usageText.trim() && !usageLocation.trim())) return;
    setIsSaving(true);
    try {
      await appendAccountUsage(dbConfig, {
        date: usageDate,
        accntId: selectedAccount.accntId,
        accountNo: selectedAccount.currentAccountNo,
        usedFor: usageText.trim() || selectedAccount.currentUsedFor,
        location: usageLocation.trim(),
        actorUsername: currentUser.username,
        actorRole: currentUser.accessLevel,
      });
      setShowAddUsage(false);
      setUsageText('');
      setUsageLocation('');
      setToast({ id: Date.now(), tone: 'success', text: `Usage / location updated for ${selectedAccount.accntId}.` });
      await loadData(true);
    } catch (err) {
      setToast({
        id: Date.now(),
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to update usage.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSaveStatus = async () => {
    if (!selectedAccount) return;
    setIsSaving(true);
    try {
      await appendAccountStatus(dbConfig, {
        date: statusDate,
        accntId: selectedAccount.accntId,
        accountNo: selectedAccount.currentAccountNo,
        status: statusNext,
        remarks: statusRemarks.trim(),
        actorUsername: currentUser.username,
        actorRole: currentUser.accessLevel,
      });
      setShowAddStatus(false);
      setStatusRemarks('');
      setToast({
        id: Date.now(),
        tone: 'success',
        text: `Status for ${selectedAccount.accntId} updated to ${statusNext}.`,
      });
      await loadData(true);
    } catch (err) {
      setToast({
        id: Date.now(),
        tone: 'error',
        text: err instanceof Error ? err.message : 'Failed to update status.',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const startNewBiller = () => {
    setEditingBiller({
      billerId: generateNextBillerId(billers),
      billerCode: '',
      billerName: '',
      legalPayeeName: '',
      utilityType: 'POWER',
      defaultPayType: 'Cheque',
      defaultRfpFormat: 'Electricity',
      aliasesText: '',
      paymentNotes: '',
      status: 'ACTIVE',
    });
  };

  const selectBillerForEdit = (b: BillerRecord) => {
    setEditingBiller({
      rowIndex: b.rowIndex,
      billerId: b.billerId,
      billerCode: b.billerCode,
      billerName: b.billerName,
      legalPayeeName: b.legalPayeeName,
      utilityType: b.utilityType || 'POWER',
      defaultPayType: b.defaultPayType || 'Cheque',
      defaultRfpFormat: b.defaultRfpFormat || 'Electricity',
      aliasesText: b.aliases.join(' | '),
      paymentNotes: b.paymentNotes,
      status: b.status || 'ACTIVE',
    });
  };

  const handleSaveBiller = () => {
    if (!editingBiller) return;
    if (!editingBiller.billerName.trim()) {
      setToast({ id: Date.now(), tone: 'error', text: 'Canonical Biller Name is required.' });
      return;
    }
    const target = editingBiller;
    onRequestConfirm({
      title: target.rowIndex ? `Update Biller ${target.billerName}?` : `Add Biller ${target.billerName}?`,
      description: `This writes to LUT_Billers (${target.billerId}) and updates Pay Method recommendations across the portal.`,
      confirmLabel: target.rowIndex ? 'Save Biller Changes' : 'Add Biller',
      onConfirm: async () => {
        setIsSaving(true);
        try {
          const aliases = target.aliasesText
            .split(/[|,]/)
            .map((s) => s.trim())
            .filter(Boolean);
          await saveBillerRecord(dbConfig, {
            rowIndex: target.rowIndex,
            billerId: target.billerId,
            billerCode: target.billerCode || target.billerName.slice(0, 8).toUpperCase(),
            billerName: target.billerName,
            legalPayeeName: target.legalPayeeName,
            utilityType: target.utilityType,
            defaultPayType: target.defaultPayType,
            defaultRfpFormat: target.defaultRfpFormat,
            aliases,
            paymentNotes: target.paymentNotes,
            status: target.status,
            actorUsername: currentUser.username,
            actorRole: currentUser.accessLevel,
          });
          setToast({
            id: Date.now(),
            tone: 'success',
            text: `Saved biller ${target.billerName} (${target.billerId}).`,
          });
          await loadData(true);
        } catch (err) {
          setToast({
            id: Date.now(),
            tone: 'error',
            text: err instanceof Error ? err.message : 'Failed to save biller.',
          });
        } finally {
          setIsSaving(false);
        }
      },
    });
  };

  return (
    <main className="mx-auto max-w-[1680px] px-4 py-5 sm:px-6 space-y-4">
      <ToastBanner message={toastMessage} onDismiss={() => setToastMessage(null)} />
      {errorMessage && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs text-red-700">
          <span>{errorMessage}</span>
          <button type="button" onClick={() => setErrorMessage(null)} className="text-red-500 hover:text-red-800">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top Header & Sub-Tab Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
            {canViewAccounts && (
              <button
                type="button"
                onClick={() => setActiveSubTab('accounts')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeSubTab === 'accounts'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Accounts Directory ({masterAccounts.length})
              </button>
            )}
            {canViewBillers && (
              <button
                type="button"
                onClick={() => setActiveSubTab('billers')}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                  activeSubTab === 'billers'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Billers Directory ({billers.length})
              </button>
            )}
          </div>
          <span className="hidden md:inline text-xs text-slate-500">
            Effective-dated master registry · Permanent <code className="font-mono">AccntID</code> · Unified cross-account history
          </span>
        </div>

        <div className="flex items-center gap-2">
          {canOpenAdminMigration && masterAccounts.length === 0 && (
            <button
              type="button"
              onClick={onOpenAdminMigration}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100"
            >
              <Sparkles className="h-3.5 w-3.5" />
              Run Account Migration Wizard
            </button>
          )}
          <button
            type="button"
            onClick={() => void loadData(true)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canEdit && activeSubTab === 'accounts' && (
            <button
              type="button"
              onClick={openCreateAccountModal}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Account
            </button>
          )}
          {effectiveCanEditBillers && activeSubTab === 'billers' && (
            <button
              type="button"
              onClick={startNewBiller}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Biller
            </button>
          )}
        </div>
      </div>

      {/* ==================== SUB-TAB 1: ACCOUNTS DIRECTORY ==================== */}
      {activeSubTab === 'accounts' && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          {/* Left / Center Master Table (8 cols) */}
          <div className="xl:col-span-8 space-y-3">
            {/* Search & Filter Pills */}
            <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[240px]">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={accountSearch}
                    onChange={(e) => setAccountSearch(e.target.value)}
                    onPaste={(e) => {
                      const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
                      if (normalized) {
                        e.preventDefault();
                        setAccountSearch(normalized);
                      }
                    }}
                    title={SMART_SEARCH_TOOLTIP}
                    placeholder="Search AccntID, Account No., CAN, Biller, Site (smart search: HAS can, dev:TNADC, a, b)..."
                    className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-8 text-xs text-slate-900"
                  />
                  {accountSearch && (
                    <button
                      type="button"
                      onClick={() => setAccountSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <select
                  value={devFilter}
                  onChange={(e) => setDevFilter(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                >
                  <option value="ALL">All Developers</option>
                  <option value="TNADC">TNADC</option>
                  <option value="CDC">CDC</option>
                  <option value="ALC">ALC</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {(['ALL', 'ACTIVE', 'INACTIVE', 'TERMINATED'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
                      statusFilter === st
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {st === 'ALL' ? 'All Status' : st}
                  </button>
                ))}
                <span className="mx-1 text-slate-300">|</span>
                {(['ALL', 'POWER', 'WATER'] as const).map((tp) => (
                  <button
                    key={tp}
                    type="button"
                    onClick={() => setTypeFilter(tp)}
                    className={`rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
                      typeFilter === tp
                        ? 'border-blue-600 bg-blue-50 text-blue-700'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {tp === 'ALL' ? 'All Types' : tp}
                  </button>
                ))}
                <span className="mx-1 text-slate-300">|</span>
                <button
                  type="button"
                  onClick={() => setRenamedOnly((v) => !v)}
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-medium transition-colors ${
                    renamedOnly
                      ? 'border-blue-600 bg-blue-50 text-blue-700'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  <Link2 className="h-3 w-3" />
                  Has Account# Change
                </button>
                <span className="ml-auto text-slate-500 tabular-nums">
                  Showing {filteredAccounts.length} of {masterAccounts.length}
                </span>
              </div>
            </div>

            {/* Accounts Table */}
            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              {isLoading ? (
                <div className="p-10 text-center text-xs text-slate-500">Loading master accounts…</div>
              ) : filteredAccounts.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <p className="text-sm font-semibold text-slate-800">
                    {masterAccounts.length === 0
                      ? 'No accounts in LUT_Accnts yet'
                      : 'No accounts match your current filters'}
                  </p>
                  <p className="text-xs text-slate-500">
                    {masterAccounts.length === 0
                      ? 'Run the 4-stage Account & Biller Migration Wizard in Admin Console to import from POWER WATER BILLS, or add accounts manually.'
                      : 'Try clearing your search or status filter.'}
                  </p>
                  {masterAccounts.length === 0 && canOpenAdminMigration && (
                    <button
                      type="button"
                      onClick={onOpenAdminMigration}
                      className="mt-2 inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      Open Account Migration Wizard
                    </button>
                  )}
                </div>
              ) : (
                <div className="max-h-[68vh] overflow-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2">AccntID</th>
                        <th className="px-3 py-2">Account No / CAN</th>
                        <th className="px-3 py-2">Type</th>
                        <th className="px-3 py-2">Biller</th>
                        <th className="px-3 py-2">Site / Dev</th>
                        <th className="px-3 py-2">Current Used For</th>
                        <th className="px-3 py-2">Adaptive Due</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredAccounts.map((acc) => {
                        const isSelected = selectedAccount?.accntId === acc.accntId;
                        return (
                          <tr
                            key={acc.accntId}
                            onClick={() => setSelectedAccntId(acc.accntId)}
                            className={`cursor-pointer transition-colors ${
                              isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {acc.accntId}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <div className="font-mono font-semibold text-slate-900">
                                {acc.currentAccountNo}
                              </div>
                              {acc.currentAccountNoAlt && (
                                <div className="text-[10.5px] font-mono text-slate-500">
                                  CAN: {acc.currentAccountNoAlt}
                                </div>
                              )}
                              {acc.hasAccountNumberChange && (
                                <span className="mt-0.5 inline-flex items-center gap-0.5 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-medium text-blue-700">
                                  <Link2 className="h-2.5 w-2.5" />
                                  {acc.previousAccountNos.length} prev #
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span
                                className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold ${utilityTypeBadgeClasses(
                                  acc.utilityType
                                )}`}
                              >
                                {acc.utilityType || 'POWER'}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-medium text-slate-900 max-w-[200px] truncate">
                                {acc.biller || '—'}
                              </div>
                              {(acc.smeType || acc.group) && (
                                <div className="text-[10.5px] text-slate-500 truncate max-w-[200px]">
                                  {acc.smeType || acc.group}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span className="font-medium text-slate-900">{acc.site || '—'}</span>
                              {acc.developer && (
                                <span className="ml-1 text-[10.5px] text-slate-500">· {acc.developer}</span>
                              )}
                            </td>
                            <td className="px-3 py-2 max-w-[220px]">
                              <div className="truncate text-slate-700" title={acc.currentUsedFor}>
                                {acc.currentUsedFor || '—'}
                              </div>
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap text-[11px] text-slate-600 tabular-nums">
                              {acc.adaptiveDueDay ? (
                                <div>
                                  <div className="font-medium text-slate-800">~Day {acc.adaptiveDueDay}</div>
                                  {acc.adaptiveLastBillPeriod && (
                                    <div className="text-[10px] text-slate-500">{acc.adaptiveLastBillPeriod}</div>
                                  )}
                                </div>
                              ) : (
                                <span className="text-slate-400">No bills yet</span>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClasses(
                                  acc.currentStatus
                                )}`}
                              >
                                {acc.currentStatus}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Right-Side Account Detail & Effective-Dated Timelines (4 cols) */}
          <div className="xl:col-span-4">
            {selectedAccount ? (
              <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-4 sticky top-20">
                {/* Header */}
                <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-blue-700">
                        {selectedAccount.accntId}
                      </span>
                      <span
                        className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClasses(
                          selectedAccount.currentStatus
                        )}`}
                      >
                        {selectedAccount.currentStatus}
                      </span>
                    </div>
                    <h2 className="mt-1 font-mono text-base font-bold text-slate-900">
                      {selectedAccount.currentAccountNo}
                    </h2>
                    <p className="text-xs text-slate-600">
                      {selectedAccount.biller} · {selectedAccount.site} ({selectedAccount.developer || '—'})
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenAccountLedger(selectedAccount.currentAccountNo)}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-[11px] font-semibold text-blue-700 hover:bg-blue-100"
                    title="Open Unified Account Historical Ledger in Reports"
                  >
                    Unified Ledger
                    <ExternalLink className="h-3 w-3" />
                  </button>
                </div>

                {/* Action Buttons */}
                {canEdit && (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => openEditOrRenameAccountModal(selectedAccount, 'edit')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Edit3 className="h-3.5 w-3.5" />
                      Edit Profile
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditOrRenameAccountModal(selectedAccount, 'rename')}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
                    >
                      <Hash className="h-3.5 w-3.5" />
                      Change Account No.
                    </button>
                  </div>
                )}

                {/* Linked Account Numbers Strip */}
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1.5">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-700">
                    <Link2 className="h-3.5 w-3.5 text-blue-600" />
                    Linked Account Numbers (Unified History)
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px] font-mono">
                    <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800">
                      Current: {selectedAccount.currentAccountNo}
                    </span>
                    {selectedAccount.currentAccountNoAlt && (
                      <span className="rounded border border-slate-200 bg-white px-2 py-0.5 text-slate-700">
                        CAN: {selectedAccount.currentAccountNoAlt}
                      </span>
                    )}
                    {selectedAccount.previousAccountNos.map((prev) => (
                      <span
                        key={prev}
                        className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-800"
                      >
                        Prev: {prev}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Metadata Grid */}
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2">
                    <div className="text-[10px] uppercase text-slate-500">Type / SME Type</div>
                    <div className="font-semibold text-slate-900">
                      {selectedAccount.utilityType} · {selectedAccount.smeType || selectedAccount.group || '—'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2">
                    <div className="text-[10px] uppercase text-slate-500">Service Rate (Modifier)</div>
                    <div className="font-semibold text-slate-900">{selectedAccount.modifier || '—'}</div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2">
                    <div className="text-[10px] uppercase text-slate-500">Current Location (Blk &amp; Lot)</div>
                    <div className="font-semibold text-slate-900">
                      {selectedAccount.currentLocation || '—'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-2">
                    <div className="flex items-center gap-1 text-[10px] uppercase text-slate-500">
                      <CalendarClock className="h-3 w-3" />
                      Adaptive Cadence
                    </div>
                    <div className="font-semibold text-slate-900">
                      {selectedAccount.adaptiveDueDay
                        ? `~Day ${selectedAccount.adaptiveDueDay} (${selectedAccount.adaptiveBillCount} bills)`
                        : 'No bills recorded'}
                    </div>
                  </div>
                </div>

                {/* Usage & Relocation History Timeline (LUT_AccntUsage) */}
                <div className="space-y-2 border-t border-slate-100 pt-3">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <Tag className="h-3.5 w-3.5 text-slate-500" />
                      Usage &amp; Relocation History (LUT_AccntUsage)
                    </h3>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => setShowAddUsage((v) => !v)}
                        className="text-[11px] font-semibold text-blue-700 hover:underline"
                      >
                        {showAddUsage ? 'Cancel' : '+ Add Usage / Location'}
                      </button>
                    )}
                  </div>
                  {showAddUsage && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-2">
                      <NumericDateInput
                        value={usageDate}
                        onChange={setUsageDate}
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                      />
                      <input
                        type="text"
                        value={usageText}
                        onChange={(e) => setUsageText(e.target.value)}
                        placeholder="Used For (e.g., Admin Office, Contractor Barracks)"
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                      />
                      <input
                        type="text"
                        value={usageLocation}
                        onChange={(e) => setUsageLocation(e.target.value)}
                        placeholder="Location / Blk & Lot (e.g., Blk 5 Lot 12 — for service relocation)"
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                      />
                      <button
                        type="button"
                        disabled={isSaving || (!usageText.trim() && !usageLocation.trim())}
                        onClick={() => void handleSaveUsage()}
                        className="w-full rounded-lg bg-blue-700 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                      >
                        Save Usage / Relocation Entry
                      </button>
                    </div>
                  )}
                  <div className="space-y-1.5 max-h-36 overflow-auto">
                    {selectedAccount.usageHistory.length === 0 ? (
                      <p className="text-[11px] text-slate-400">No usage or relocation entries logged yet.</p>
                    ) : (
                      selectedAccount.usageHistory.map((u, i) => (
                        <div
                          key={`${u.rowIndex}-${i}`}
                          className="flex items-start justify-between gap-2 rounded-md border border-slate-100 bg-slate-50/60 px-2.5 py-1.5 text-[11px]"
                        >
                          <div>
                            <div className="font-medium text-slate-800">{u.usedFor || '—'}</div>
                            {u.location && (
                              <div className="text-[10px] text-slate-500">Location: {u.location}</div>
                            )}
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-slate-500">
                            {formatDisplayDate(u.date) || u.date}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                {/* Rolling Status Timeline (LUT_AccntStatus) */}
                <div className="space-y-2 border-t border-slate-100 pt-3">
                  <div className="flex items-center justify-between">
                    <h3 className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                      <History className="h-3.5 w-3.5 text-slate-500" />
                      Rolling Status (LUT_AccntStatus)
                    </h3>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => {
                          setStatusNext(selectedAccount.currentStatus);
                          setShowAddStatus((v) => !v);
                        }}
                        className="text-[11px] font-semibold text-blue-700 hover:underline"
                      >
                        {showAddStatus ? 'Cancel' : '+ Update Status'}
                      </button>
                    )}
                  </div>
                  {showAddStatus && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-2">
                      <div className="grid grid-cols-2 gap-2">
                        <NumericDateInput
                          value={statusDate}
                          onChange={setStatusDate}
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                        />
                        <select
                          value={statusNext}
                          onChange={(e) => setStatusNext(e.target.value)}
                          className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                        >
                          {ACCOUNT_STATUS_OPTIONS.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </div>
                      <input
                        type="text"
                        value={statusRemarks}
                        onChange={(e) => setStatusRemarks(e.target.value)}
                        placeholder="Remarks (e.g., Reconnected, Turned over to HOA)"
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                      />
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => void handleSaveStatus()}
                        className="w-full rounded-lg bg-blue-700 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                      >
                        Append Status Update
                      </button>
                    </div>
                  )}
                  <div className="space-y-1.5 max-h-36 overflow-auto">
                    {selectedAccount.statusHistory.length === 0 ? (
                      <p className="text-[11px] text-slate-400">No rolling status entries logged yet.</p>
                    ) : (
                      selectedAccount.statusHistory.map((st, i) => (
                        <div
                          key={`${st.rowIndex}-${i}`}
                          className="flex items-start justify-between gap-2 rounded-md border border-slate-100 bg-slate-50/60 px-2.5 py-1.5 text-[11px]"
                        >
                          <div>
                            <span
                              className={`inline-flex rounded border px-1.5 py-0.5 text-[9.5px] font-semibold ${statusPillClasses(
                                st.status
                              )}`}
                            >
                              {st.status}
                            </span>
                            {st.remarks && (
                              <span className="ml-1.5 text-slate-600">{st.remarks}</span>
                            )}
                          </div>
                          <span className="shrink-0 font-mono text-[10px] text-slate-500">
                            {formatDisplayDate(st.date) || st.date}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500">
                Select an account to view its linked numbers, usage history, and rolling status timeline.
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== SUB-TAB 2: BILLERS DIRECTORY (LUT_Billers) ==================== */}
      {activeSubTab === 'billers' && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-12">
          <div className="xl:col-span-8 space-y-3">
            <div className="rounded-xl border border-slate-200 bg-white p-3 flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={billerSearch}
                  onChange={(e) => setBillerSearch(e.target.value)}
                  placeholder="Search biller code, canonical name, legal payee, or OCR alias..."
                  className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-900"
                />
                {billerSearch && (
                  <button
                    type="button"
                    onClick={() => setBillerSearch('')}
                    aria-label="Clear biller search"
                    title="Clear search"
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              <span className="text-xs text-slate-500 tabular-nums">{filteredBillers.length} billers</span>
            </div>

            <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
              {filteredBillers.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <Building2 className="mx-auto h-7 w-7 text-slate-300" />
                  <p className="text-sm font-semibold text-slate-800">No billers in LUT_Billers yet</p>
                  <p className="text-xs text-slate-500">
                    Add billers manually or run the Account & Biller Migration Wizard to auto-seed from your existing sheets.
                  </p>
                </div>
              ) : (
                <div className="max-h-[68vh] overflow-auto">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2">Code</th>
                        <th className="px-3 py-2">Canonical Name & Legal Payee</th>
                        <th className="px-3 py-2">Type</th>
                        <th className="px-3 py-2">Default Pay</th>
                        <th className="px-3 py-2">RFP Format</th>
                        <th className="px-3 py-2 text-right">Active Accts</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredBillers.map((b) => {
                        const isSelected = editingBiller?.billerId === b.billerId;
                        const activeCount = billerAccountCounts.get(b.billerName.trim().toLowerCase()) || 0;
                        return (
                          <tr
                            key={b.billerId}
                            onClick={() => selectBillerForEdit(b)}
                            className={`cursor-pointer transition-colors ${
                              isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="px-3 py-2 font-mono font-semibold text-slate-900 whitespace-nowrap">
                              {b.billerCode || b.billerId}
                            </td>
                            <td className="px-3 py-2">
                              <div className="font-semibold text-slate-900">{b.billerName}</div>
                              {b.legalPayeeName && (
                                <div className="text-[10.5px] text-slate-500">{b.legalPayeeName}</div>
                              )}
                              {b.aliases.length > 0 && (
                                <div className="mt-0.5 flex flex-wrap gap-1">
                                  {b.aliases.slice(0, 3).map((al) => (
                                    <span
                                      key={al}
                                      className="rounded bg-slate-100 px-1.5 py-0.5 text-[9.5px] text-slate-600"
                                    >
                                      {al}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span
                                className={`inline-flex rounded border px-1.5 py-0.5 text-[10px] font-semibold ${utilityTypeBadgeClasses(
                                  b.utilityType
                                )}`}
                              >
                                {b.utilityType}
                              </span>
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap font-medium text-slate-800">
                              {b.defaultPayType || '—'}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                              {b.defaultRfpFormat || '—'}
                            </td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-800">
                              {activeCount}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span
                                className={`inline-flex rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusPillClasses(
                                  b.status
                                )}`}
                              >
                                {b.status}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* Right Biller Editor Panel */}
          <div className="xl:col-span-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 sticky top-20">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <h3 className="text-sm font-semibold text-slate-900">
                  {editingBiller
                    ? editingBiller.rowIndex
                      ? `Edit Biller · ${editingBiller.billerId}`
                      : `New Biller · ${editingBiller.billerId}`
                    : 'Biller Details'}
                </h3>
                {editingBiller && (
                  <button
                    type="button"
                    onClick={() => setEditingBiller(null)}
                    className="text-xs text-slate-400 hover:text-slate-700"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>

              {!editingBiller ? (
                <div className="py-6 text-center space-y-2">
                  <p className="text-xs text-slate-500">
                    Click any biller on the left to inspect or edit its pay method, legal payee name, and OCR aliases.
                  </p>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={startNewBiller}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-800"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Biller
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5 text-xs">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Biller Code</label>
                      <input
                        type="text"
                        value={editingBiller.billerCode}
                        onChange={(e) =>
                          setEditingBiller({ ...editingBiller, billerCode: e.target.value.toUpperCase() })
                        }
                        placeholder="MERALCO"
                        disabled={!canEdit}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Utility Type</label>
                      <select
                        value={editingBiller.utilityType}
                        onChange={(e) =>
                          setEditingBiller({ ...editingBiller, utilityType: e.target.value })
                        }
                        disabled={!canEdit}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                      >
                        {UTILITY_TYPE_OPTIONS.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Canonical Biller Name *</label>
                    <input
                      type="text"
                      value={editingBiller.billerName}
                      onChange={(e) =>
                        setEditingBiller({ ...editingBiller, billerName: e.target.value })
                      }
                      disabled={!canEdit}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Legal Payee Name (Cheque / RFP)
                    </label>
                    <input
                      type="text"
                      value={editingBiller.legalPayeeName}
                      onChange={(e) =>
                        setEditingBiller({ ...editingBiller, legalPayeeName: e.target.value })
                      }
                      placeholder="Optional formal payee name"
                      disabled={!canEdit}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Default Pay Type</label>
                      <select
                        value={editingBiller.defaultPayType}
                        onChange={(e) =>
                          setEditingBiller({ ...editingBiller, defaultPayType: e.target.value })
                        }
                        disabled={!canEdit}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                      >
                        {PAY_TYPE_OPTIONS.map((p) => (
                          <option key={p} value={p}>
                            {p}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Default RFP Format</label>
                      <select
                        value={editingBiller.defaultRfpFormat}
                        onChange={(e) =>
                          setEditingBiller({ ...editingBiller, defaultRfpFormat: e.target.value })
                        }
                        disabled={!canEdit}
                        className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                      >
                        {RFP_FORMAT_OPTIONS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      OCR / Legacy Aliases (separate with | or comma)
                    </label>
                    <input
                      type="text"
                      value={editingBiller.aliasesText}
                      onChange={(e) =>
                        setEditingBiller({ ...editingBiller, aliasesText: e.target.value })
                      }
                      placeholder="MERALCO | Manila Electric | Manila Electric Co."
                      disabled={!canEdit}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Payment Notes</label>
                    <textarea
                      rows={2}
                      value={editingBiller.paymentNotes}
                      onChange={(e) =>
                        setEditingBiller({ ...editingBiller, paymentNotes: e.target.value })
                      }
                      placeholder="e.g., Pay via BPI BizLink; ref = 10-digit CAN"
                      disabled={!canEdit}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Status</label>
                    <select
                      value={editingBiller.status}
                      onChange={(e) => setEditingBiller({ ...editingBiller, status: e.target.value })}
                      disabled={!canEdit}
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="INACTIVE">INACTIVE</option>
                    </select>
                  </div>

                  {canEdit && (
                    <button
                      type="button"
                      disabled={isSaving}
                      onClick={handleSaveBiller}
                      className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-700 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {editingBiller.rowIndex ? 'Save Biller Changes' : 'Create Biller'}
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== ADD / EDIT / CHANGE ACCOUNT NO MODAL ==================== */}
      {accountModalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="w-full max-w-xl rounded-xl border border-slate-200 bg-white p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {accountModalMode === 'create'
                    ? `Register New Account (${accForm.accntId})`
                    : accountModalMode === 'rename'
                    ? `Change Account Number (${accForm.accntId})`
                    : `Update Account Snapshot (${accForm.accntId})`}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {accountModalMode === 'rename'
                    ? 'Appends a new dated row under the same permanent AccntID so all historical bills remain linked.'
                    : 'Stored as an effective-dated snapshot in LUT_Accnts.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAccountModalMode(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-xs">
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Effective Date</label>
                <NumericDateInput
                  value={accForm.date}
                  onChange={(v) => setAccForm({ ...accForm, date: v })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Utility Type</label>
                <select
                  value={accForm.type}
                  onChange={(e) => setAccForm({ ...accForm, type: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                >
                  <option value="POWER">POWER</option>
                  <option value="WATER">WATER</option>
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  {accountModalMode === 'rename' ? 'New Account No. *' : 'Account No. *'}
                </label>
                <input
                  type="text"
                  value={accForm.accountNo}
                  onChange={(e) => setAccForm({ ...accForm, accountNo: e.target.value })}
                  placeholder="e.g., 415759840101"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  CAN / Alt Account No.
                </label>
                <input
                  type="text"
                  value={accForm.accountNoAlt}
                  onChange={(e) => setAccForm({ ...accForm, accountNoAlt: e.target.value })}
                  placeholder="Optional CAN or previous #"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Biller *</label>
                <input
                  type="text"
                  list="ubpp-billers-datalist"
                  value={accForm.biller}
                  onChange={(e) => setAccForm({ ...accForm, biller: e.target.value })}
                  placeholder="Select or enter biller"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                />
                <datalist id="ubpp-billers-datalist">
                  {billers.map((b) => (
                    <option key={b.billerId} value={b.billerName} />
                  ))}
                </datalist>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">
                  Site (from LUT_Sites) *
                </label>
                <select
                  value={accForm.site}
                  onChange={(e) => setAccForm({ ...accForm, site: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                >
                  <option value="">Select Site…</option>
                  {accForm.site &&
                    !siteLookups.some((s) => s.siteCode.toLowerCase() === accForm.site.toLowerCase()) && (
                      <option value={accForm.site}>{accForm.site} (Legacy / Unlisted)</option>
                    )}
                  {siteLookups.map((s) => (
                    <option key={s.siteCode} value={s.siteCode}>
                      {s.siteCode}
                      {s.siteName ? ` — ${s.siteName}` : ''}
                      {s.developer ? ` (${s.developer})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">SME Type (Col G)</label>
                <select
                  value={accForm.smeType}
                  onChange={(e) => setAccForm({ ...accForm, smeType: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                >
                  {SME_TYPE_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Service Rate (Modifier)</label>
                <input
                  type="text"
                  value={accForm.modifier}
                  onChange={(e) => setAccForm({ ...accForm, modifier: e.target.value })}
                  placeholder="e.g., General Service B, Flat Streetlights"
                  className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                />
              </div>

              {accountModalMode === 'create' ? (
                <>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">
                      Initial Location / Blk &amp; Lot (LUT_AccntUsage)
                    </label>
                    <input
                      type="text"
                      value={accForm.location}
                      onChange={(e) => setAccForm({ ...accForm, location: e.target.value })}
                      placeholder="e.g., Blk 1 Lot 5"
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Initial Used For</label>
                    <input
                      type="text"
                      value={accForm.usedFor}
                      onChange={(e) => setAccForm({ ...accForm, usedFor: e.target.value })}
                      placeholder="e.g., Admin Office / Guard House"
                      className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                  </div>
                </>
              ) : (
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Change Reason</label>
                  <input
                    type="text"
                    value={accForm.reason}
                    onChange={(e) => setAccForm({ ...accForm, reason: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-3">
              <button
                type="button"
                onClick={() => setAccountModalMode(null)}
                className="rounded-lg border border-slate-200 px-3.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSaving}
                onClick={() => void handleSaveAccountModal()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {accountModalMode === 'rename' ? 'Append New Account No.' : 'Save Account'}
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
