import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Building2,
  CreditCard,
  FilePlus2,
  FolderKanban,
  HelpCircle,
  History,
  Landmark,
  Loader2,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  SoaRecord,
} from '../types/billing';
import {
  fetchBillingWorkspaceSnapshot,
  formatPesoDisplay,
  getCachedBillingSnapshot,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  normalizeAccountKey,
  parseMoneyNumber,
  parseSheetDateToIso,
} from '../services/billingService';
import {
  compileSmartSearch,
  matchesSmartSearch,
  normalizeSmartSearchPaste,
  SMART_SEARCH_CHEATSHEET,
  SMART_SEARCH_TOOLTIP,
} from '../utils/smartSearch';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import { ExpPermissions, ExpRouteIntent } from './types';
import {
  AccountLedgerPopupModal,
  AccountLedgerPopupTarget,
} from '../components/AccountLedgerPopupModal';
import { SoaLifecycleModal } from '../components/SoaLifecycleModal';

type SearchCategory = 'all' | 'account' | 'soa' | 'online' | 'rfp' | 'intake';

interface SearchResultItem {
  id: string;
  category: Exclude<SearchCategory, 'all'>;
  tag: string;
  tagClass: string;
  title: string;
  subtitle: string;
  status?: string;
  amount?: string;
  intent: ExpRouteIntent;
  ledgerTarget?: AccountLedgerPopupTarget;
  timelineSoa?: SoaRecord;
}

interface ExpGlobalSearchBarProps {
  dbConfig: DatabaseConfig;
  permissions: ExpPermissions;
  onNavigate: (intent: ExpRouteIntent) => void;
  onOpenAccountLedger?: (accountNo: string) => void;
}

const MAX_RESULTS_PER_CATEGORY = 15;
const MAX_TOTAL_RESULTS = 45;

export function ExpGlobalSearchBar({
  dbConfig,
  permissions,
  onNavigate,
  onOpenAccountLedger,
}: ExpGlobalSearchBarProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState<SearchCategory>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(() =>
    getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [isLoadingIndex, setIsLoadingIndex] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [ledgerTarget, setLedgerTarget] = useState<AccountLedgerPopupTarget | null>(null);
  const [timelineSoa, setTimelineSoa] = useState<SoaRecord | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // Sync with cached snapshot whenever the dropdown opens
  useEffect(() => {
    if (!open) return;
    const cached = getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID);
    if (cached && cached !== snapshot) {
      setSnapshot(cached);
    }
  }, [open, dbConfig, snapshot]);

  // Global Ctrl+K shortcut to focus search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [open]);

  const handleLoadIndex = async () => {
    if (isLoadingIndex) return;
    setIsLoadingIndex(true);
    try {
      const fresh = await fetchBillingWorkspaceSnapshot(
        dbConfig,
        DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        { forceRefresh: false }
      );
      setSnapshot(fresh);
    } catch {
      // Non-blocking
    } finally {
      setIsLoadingIndex(false);
    }
  };

  // Build account alias map (Account No -> all alt/linked account numbers) for alt-account search
  const aliasStringByNormAcc = useMemo(() => {
    const map = new Map<string, string>();
    if (!snapshot) return map;
    for (const acct of snapshot.masterAccounts || []) {
      const allNums = [
        acct.currentAccountNo,
        acct.currentAccountNoAlt,
        ...(acct.linkedAccountNos || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!allNums) continue;
      for (const raw of [
        acct.currentAccountNo,
        acct.currentAccountNoAlt,
        ...(acct.linkedAccountNos || []),
      ]) {
        const nk = normalizeAccountKey(raw || '');
        if (nk) map.set(nk, allNums);
      }
    }
    return map;
  }, [snapshot]);

  const results = useMemo<SearchResultItem[]>(() => {
    const compiled = compileSmartSearch(query);
    if (compiled.isEmpty || !snapshot) return [];

    const items: SearchResultItem[] = [];

    // 0. Quick-Jump: GCash Running Balance Ledger when query mentions "gcash"
    const qLow = query.trim().toLowerCase();
    if (permissions.canAccessGcash && (qLow === 'gcash' || qLow.includes('gcash'))) {
      items.push({
        id: 'quick-gcash-ledger',
        category: 'online',
        tag: 'GCASH',
        tagClass: 'bg-sky-50 text-sky-800 border-sky-200',
        title: 'GCash Running Balance Ledger',
        subtitle: 'Open live GCash credits, auto-extracted Online Desk debits & Daily Summary',
        status: 'Ledger',
        intent: { route: 'gcash_ledger' },
      });
    }

    // 1. Accounts (LUT_Accnts)
    const canSeeAccounts =
      permissions.canAccessAccounts ||
      permissions.canViewAccountLedgerReport ||
      permissions.canAccessSoaDirectory;
    if (canSeeAccounts && (category === 'all' || category === 'account')) {
      let count = 0;
      for (const acct of snapshot.masterAccounts || []) {
        if (count >= MAX_RESULTS_PER_CATEGORY) break;
        const accBlob = [
          acct.currentAccountNo,
          acct.currentAccountNoAlt,
          ...(acct.linkedAccountNos || []),
          (acct.currentAccountNo || '').replace(/[^a-zA-Z0-9]/g, ''),
          (acct.currentAccountNoAlt || '').replace(/[^a-zA-Z0-9]/g, ''),
        ]
          .filter(Boolean)
          .join(' ');
        const hay = [
          accBlob,
          acct.biller,
          acct.developer,
          acct.site,
          acct.smeType,
          acct.currentLocation,
          acct.currentUsedFor,
          acct.currentStatus,
        ]
          .filter(Boolean)
          .join(' ');
        if (
          !matchesSmartSearch(compiled, {
            haystack: hay,
            fields: {
              acc: accBlob,
              biller: acct.biller,
              dev: acct.developer,
              site: acct.site,
              sme: acct.smeType,
              status: acct.currentStatus || 'ACTIVE',
            },
            flags: {
              can: Boolean((acct.currentAccountNoAlt || '').trim()),
            },
          })
        ) {
          continue;
        }
        count++;
        items.push({
          id: `acct-${acct.accntId}`,
          category: 'account',
          tag: 'ACCOUNT',
          tagClass: 'bg-slate-100 text-slate-700 border-slate-300',
          title: `${acct.currentAccountNo}${acct.currentAccountNoAlt ? ` · CAN ${acct.currentAccountNoAlt}` : ''}`,
          subtitle: `${acct.biller || '—'} · ${acct.developer || '—'} · ${acct.site || '—'}${acct.smeType ? ` · ${acct.smeType}` : ''}`,
          status: acct.currentStatus || 'ACTIVE',
          intent: permissions.canAccessAccounts
            ? { route: 'accounts', search: acct.currentAccountNo }
            : permissions.canAccessSoaDirectory
            ? { route: 'soa_directory', search: acct.currentAccountNo }
            : { route: 'reports', reportTab: 'account_ledger' },
          ledgerTarget: {
            accountNo: acct.currentAccountNo,
            developer: acct.developer,
            biller: acct.biller,
          },
        });
      }
    }

    // 2. Pending Bill Intake (For_Process)
    if (permissions.canAccessSoa && (category === 'all' || category === 'intake')) {
      let count = 0;
      for (const item of snapshot.forProcessQueue || []) {
        if (count >= MAX_RESULTS_PER_CATEGORY) break;
        const alias = aliasStringByNormAcc.get(normalizeAccountKey(item.accountNo)) || '';
        const itemMonth = item.rawBillMonth || '';
        const itemYear = item.rawBillYear || '';
        const itemTotal = item.rawTotalAmount || '';
        const accBlob = `${item.accountNo} ${alias}`;
        const hay = `${item.requestId} ${accBlob} ${item.payee} ${item.developer} ${itemMonth} ${itemYear} ${item.site}`;
        if (
          !matchesSmartSearch(compiled, {
            haystack: hay,
            fields: {
              acc: accBlob,
              biller: item.payee,
              dev: item.developer,
              site: item.site,
              month: itemMonth,
              year: itemYear,
              status: 'Pending Intake',
              soa: item.requestId,
            },
            flags: {
              link: Boolean((item.driveLink || '').trim()),
              arrear: (parseMoneyNumber(item.prefillArrear || item.rawArrears) ?? 0) > 0,
            },
            amount: itemTotal ? parseMoneyNumber(itemTotal) : null,
            dueDateIso: item.prefillDueDate || parseSheetDateToIso(item.rawAiDueDate) || null,
          })
        ) {
          continue;
        }
        count++;
        items.push({
          id: `intake-${item.rowIndex}-${item.requestId}`,
          category: 'intake',
          tag: 'INTAKE',
          tagClass: 'bg-sky-50 text-sky-800 border-sky-200',
          title: `${item.accountNo || '—'}${itemMonth || itemYear ? ` · ${itemMonth} ${itemYear}`.trimEnd() : ''}`,
          subtitle: `${item.requestId || `Row #${item.rowIndex}`} · ${item.payee || '—'} · ${item.developer || '—'}`,
          status: 'Pending Intake',
          amount: itemTotal ? formatPesoDisplay(itemTotal) : undefined,
          intent: { route: 'bill_intake', search: item.requestId || item.accountNo },
          ledgerTarget: item.accountNo
            ? { accountNo: item.accountNo, developer: item.developer, biller: item.payee, year: itemYear || undefined }
            : undefined,
        });
      }
    }

    // 3. SOAs (SOA Directory)
    if (permissions.canAccessSoaDirectory && (category === 'all' || category === 'soa')) {
      let count = 0;
      for (const soa of snapshot.soaAll || []) {
        if (count >= MAX_RESULTS_PER_CATEGORY) break;
        const alias = aliasStringByNormAcc.get(normalizeAccountKey(soa.accountNo)) || '';
        const accBlob = `${soa.accountNo} ${alias}`;
        const hay = `${soa.soaId} ${accBlob} ${soa.payee} ${soa.developer} ${soa.site || ''} ${soa.month} ${soa.year} ${soa.matchedRfpRef || ''} ${soa.matchedCvNo || ''} ${soa.lifecycleStatus} ${soa.type || ''}`;
        const isClosed =
          soa.lifecycleStatus === 'Paid' ||
          soa.lifecycleStatus === 'Paid & Liquidated' ||
          soa.lifecycleStatus === 'Settled via Advance' ||
          soa.lifecycleStatus === 'Zero Bill' ||
          soa.lifecycleStatus === 'Credit Carryover' ||
          soa.lifecycleStatus === 'Cancelled';
        if (
          !matchesSmartSearch(compiled, {
            haystack: hay,
            fields: {
              acc: accBlob,
              soa: soa.soaId,
              biller: soa.payee,
              dev: soa.developer,
              site: soa.site,
              month: soa.month,
              year: soa.year,
              rfp: soa.matchedRfpRef,
              cv: soa.matchedCvNo,
              status: soa.lifecycleStatus,
              type: soa.type,
            },
            flags: {
              rfp: Boolean(soa.hasRfp || soa.matchedRfpRef),
              cv: Boolean(soa.matchedCvNo),
              or: soa.lifecycleStatus === 'Paid' || soa.lifecycleStatus === 'Paid & Liquidated',
              link: Boolean((soa.link || '').trim()),
              arrear: (parseMoneyNumber(soa.arrear) ?? 0) > 0,
              online: Boolean(soa.isInOnlinePayment),
              paid: soa.lifecycleStatus === 'Paid' || soa.lifecycleStatus === 'Paid & Liquidated',
              deferred: Boolean(soa.isDeferredActive || soa.isDeferred),
              contested: Boolean(soa.isContested),
            },
            amount: parseMoneyNumber(soa.totalDue),
            dueDateIso: parseSheetDateToIso(soa.dueDate) || null,
            isSettledOrClosed: isClosed,
          })
        ) {
          continue;
        }
        count++;
        items.push({
          id: `soa-${soa.rowIndex}-${soa.soaId}`,
          category: 'soa',
          tag: soa.isLoss ? 'LOSS' : 'SOA',
          tagClass: soa.isLoss
            ? 'bg-rose-50 text-rose-800 border-rose-200'
            : 'bg-blue-50 text-blue-800 border-blue-200',
          title: `${soa.accountNo} · ${soa.month} ${soa.year}`,
          subtitle: `${soa.soaId || `Row #${soa.rowIndex}`} · ${soa.payee || '—'} · ${soa.developer || '—'}${soa.matchedRfpRef ? ` · RFP ${soa.matchedRfpRef}` : ''}`,
          status: soa.lifecycleStatus,
          amount: formatPesoDisplay(soa.totalDue),
          intent: { route: 'soa_directory', search: soa.soaId || soa.accountNo },
          ledgerTarget: {
            accountNo: soa.accountNo,
            developer: soa.developer,
            biller: soa.payee,
            year: soa.year,
            highlightMonth: soa.month,
            highlightRfpNo: soa.matchedRfpRef || undefined,
          },
          timelineSoa: soa,
        });
      }
    }

    // 4. Online Payments
    if (
      (permissions.canAccessOnlinePayment || permissions.canAccessOnlineDesk) &&
      (category === 'all' || category === 'online')
    ) {
      let count = 0;
      for (const op of snapshot.onlinePaymentRows || []) {
        if (count >= MAX_RESULTS_PER_CATEGORY) break;
        if (isMovedToChequeStatus(op.status)) continue;
        const alias = aliasStringByNormAcc.get(normalizeAccountKey(op.accountNo)) || '';
        const accBlob = `${op.accountNo} ${alias}`;
        const isPaid = isOnlinePaymentRecordPaid(op);
        const hay = `${op.soaId} ${accBlob} ${op.payee} ${op.developer} ${op.month} ${op.year} ${op.paymentRef || ''} ${op.sourceFund || ''} ${op.status}`;
        if (
          !matchesSmartSearch(compiled, {
            haystack: hay,
            fields: {
              acc: accBlob,
              soa: op.soaId,
              biller: op.payee,
              dev: op.developer,
              month: op.month,
              year: op.year,
              ref: op.paymentRef,
              fund: op.sourceFund,
              status: isPaid ? 'Paid Online' : op.status || 'Queued Online',
            },
            flags: {
              rfp: /rfp created|liquidat/i.test(op.status || ''),
              online: true,
              paid: isPaid,
              fee:
                (parseMoneyNumber(op.transactionFee) ?? 0) +
                  (parseMoneyNumber(op.transferFee) ?? 0) >
                0,
              link: Boolean((op.link || '').trim()),
            },
            amount: parseMoneyNumber(op.actualAmountPaid || op.totalDue),
            dueDateIso: parseSheetDateToIso(op.dueDate) || null,
            isSettledOrClosed: isPaid,
          })
        ) {
          continue;
        }
        count++;
        items.push({
          id: `op-${op.rowIndex}-${op.soaId}`,
          category: 'online',
          tag: 'ONLINE',
          tagClass: 'bg-indigo-50 text-indigo-800 border-indigo-200',
          title: `${op.accountNo} · ${op.month} ${op.year}`,
          subtitle: `${op.soaId || `Row #${op.rowIndex}`} · ${op.payee || '—'}${op.sourceFund ? ` · ${op.sourceFund}` : ''}${op.paymentRef ? ` · Ref ${op.paymentRef}` : ''}`,
          status: isPaid ? 'Paid Online' : op.status || 'Queued Online',
          amount: formatPesoDisplay(op.actualAmountPaid || op.totalDue),
          intent: permissions.canAccessOnlinePayment
            ? { route: 'online_pay', search: op.soaId || op.accountNo }
            : { route: 'online_desk', deskTab: isPaid ? 'for_rfp' : 'to_pay' },
          ledgerTarget: {
            accountNo: op.accountNo,
            developer: op.developer,
            biller: op.payee,
            year: op.year,
            highlightMonth: op.month,
          },
        });
      }
    }

    // 5. RFPs & CVs (RFP Directory + Legacy 2026 Cancelled Migrated RFPs)
    if (permissions.canAccessCvReleases && (category === 'all' || category === 'rfp')) {
      let count = 0;
      const allSearchableRfpGroups = [
        ...(snapshot.rfpGroups || []),
        ...(snapshot.migratedCancelledRfpGroups || []),
      ];
      for (const grp of allSearchableRfpGroups) {
        if (count >= MAX_RESULTS_PER_CATEGORY) break;
        const accList = grp.rows.map((r) => {
          const al = aliasStringByNormAcc.get(normalizeAccountKey(r.accountNo)) || '';
          return `${r.accountNo} ${al} ${r.requestId}`;
        });
        const accBlob = accList.join(' ');
        const originHint =
          grp.sourceOrigin === 'Migrated_Bills_2026'
            ? 'migrated 2026 legacy cancelled'
            : grp.hasMigratedSource
            ? 'migrated 2026'
            : '';
        const hay = `${grp.rfpNo} ${grp.cvNumber || ''} ${grp.developer} ${grp.billerSummary} ${grp.stage} ${grp.payType || ''} ${grp.cancelReason || ''} ${originHint} ${accBlob}`;
        if (
          !matchesSmartSearch(compiled, {
            haystack: hay,
            fields: {
              acc: accBlob,
              rfp: grp.rfpNo,
              cv: grp.cvNumber,
              dev: grp.developer,
              biller: grp.billerSummary,
              status: grp.stage,
              type: grp.payType,
            },
            flags: {
              rfp: true,
              cv: Boolean((grp.cvNumber || '').trim()),
              or: grp.orReceipts.length > 0,
              online: Boolean(grp.isOnlineLiquidation),
              paid: grp.stage === 'Paid' || grp.stage === 'Paid & Liquidated',
            },
            amount: grp.totalAmount,
          })
        ) {
          continue;
        }
        count++;
        const singleRow = grp.rows.length === 1 ? grp.rows[0] : null;
        const isLegacyMigratedCancelled = grp.sourceOrigin === 'Migrated_Bills_2026';
        items.push({
          id: `rfp-${grp.groupKey}`,
          category: 'rfp',
          tag: isLegacyMigratedCancelled ? '2026 CANCELLED' : grp.isCancelled ? 'CANCELLED RFP' : 'RFP',
          tagClass: isLegacyMigratedCancelled
            ? 'bg-amber-50 text-amber-800 border-amber-200'
            : grp.isCancelled
            ? 'bg-rose-50 text-rose-800 border-rose-200'
            : 'bg-emerald-50 text-emerald-800 border-emerald-200',
          title: `${grp.rfpNo || 'Draft RFP'}${grp.cvNumber ? ` · CV ${grp.cvNumber}` : ''}`,
          subtitle: `${grp.developer || '—'} · ${grp.billerSummary || '—'} · ${grp.rows.length} bill${grp.rows.length === 1 ? '' : 's'}${isLegacyMigratedCancelled ? ' · Migrated_Bills_2026' : ''}`,
          status: grp.stage,
          amount: formatPesoDisplay(grp.totalAmount),
          intent: {
            route: 'cv_releases',
            search: grp.rfpNo,
            rfpTab: grp.isCancelled ? 'cancelled_history' : 'releasing',
          },
          ledgerTarget:
            singleRow && singleRow.accountNo
              ? {
                  accountNo: singleRow.accountNo,
                  developer: grp.developer,
                  biller: singleRow.biller || grp.billerSummary,
                  year: singleRow.year || undefined,
                  highlightMonth: singleRow.month || undefined,
                  highlightRfpNo: grp.rfpNo || undefined,
                }
              : undefined,
        });
      }
    }

    return items.slice(0, MAX_TOTAL_RESULTS);
  }, [query, snapshot, category, permissions, aliasStringByNormAcc]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, category]);

  const handleOpenItem = (item: SearchResultItem) => {
    setOpen(false);
    if (
      item.category === 'account' &&
      !permissions.canAccessAccounts &&
      !permissions.canAccessSoaDirectory &&
      onOpenAccountLedger &&
      item.ledgerTarget
    ) {
      onOpenAccountLedger(item.ledgerTarget.accountNo);
      return;
    }
    onNavigate(item.intent);
  };

  const handleFallbackEnter = () => {
    const q = query.trim();
    if (!q) return;
    if (results.length > 0) {
      handleOpenItem(results[Math.min(activeIndex, results.length - 1)]);
      return;
    }
    // Smart fallback routing when snapshot isn't loaded yet
    const looksLikeRfp = /^([a-z]{2,6}-)?20\d{2}-\d{2}-\d+/i.test(q) || /^cv[-\s]?\d+/i.test(q);
    if (looksLikeRfp && permissions.canAccessCvReleases) {
      setOpen(false);
      onNavigate({ route: 'cv_releases', search: q, rfpTab: 'releasing' });
    } else if (permissions.canAccessSoaDirectory) {
      setOpen(false);
      onNavigate({ route: 'soa_directory', search: q });
    } else if (permissions.canAccessCvReleases) {
      setOpen(false);
      onNavigate({ route: 'cv_releases', search: q, rfpTab: 'releasing' });
    }
  };

  const permittedCategories: Array<{ key: SearchCategory; label: string }> = [
    { key: 'all', label: 'All' },
    ...(permissions.canAccessAccounts ||
    permissions.canViewAccountLedgerReport ||
    permissions.canAccessSoaDirectory
      ? [{ key: 'account' as const, label: 'Accounts' }]
      : []),
    ...(permissions.canAccessSoaDirectory ? [{ key: 'soa' as const, label: 'SOAs' }] : []),
    ...(permissions.canAccessOnlinePayment || permissions.canAccessOnlineDesk
      ? [{ key: 'online' as const, label: 'Online Pay' }]
      : []),
    ...(permissions.canAccessCvReleases ? [{ key: 'rfp' as const, label: 'RFPs & CVs' }] : []),
    ...(permissions.canAccessSoa ? [{ key: 'intake' as const, label: 'Bill Intake' }] : []),
  ];

  const renderCategoryIcon = (cat: SearchResultItem['category']) => {
    switch (cat) {
      case 'account':
        return <Building2 className="h-3.5 w-3.5 text-slate-500" />;
      case 'intake':
        return <FilePlus2 className="h-3.5 w-3.5 text-sky-600" />;
      case 'soa':
        return <FolderKanban className="h-3.5 w-3.5 text-blue-600" />;
      case 'online':
        return <CreditCard className="h-3.5 w-3.5 text-indigo-600" />;
      case 'rfp':
        return <Landmark className="h-3.5 w-3.5 text-emerald-600" />;
    }
  };

  return (
    <>
      <div ref={containerRef} className="relative hidden w-full max-w-lg md:block">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQuery(e.target.value);
              setOpen(true);
            }}
            onPaste={(e) => {
              const normalized = normalizeSmartSearchPaste(e.clipboardData.getData('text'));
              if (normalized) {
                e.preventDefault();
                setQuery(normalized);
                setOpen(true);
              }
            }}
            title={SMART_SEARCH_TOOLTIP}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setOpen(false);
                inputRef.current?.blur();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((prev) => (results.length > 0 ? (prev + 1) % results.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((prev) =>
                  results.length > 0 ? (prev - 1 + results.length) % results.length : 0
                );
              } else if (e.key === 'Enter') {
                e.preventDefault();
                handleFallbackEnter();
              }
            }}
            placeholder="Search any Account, CAN, SOA, Online Pay, or RFP… (Ctrl+K)"
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-9 pr-14 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-blue-500"
          />
          {query ? (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              aria-label="Clear global search"
              title="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : (
            <kbd className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-400">
              Ctrl K
            </kbd>
          )}
        </div>

        {/* File-Explorer Style Results Dropdown */}
        {open && (
          <div className="absolute left-0 right-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
            {/* Filter Pills Bar */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-200 bg-slate-50 px-3 py-2 dark:border-slate-700 dark:bg-slate-800/80">
              <div className="flex flex-wrap items-center gap-1">
                {permittedCategories.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setCategory(c.key)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors ${
                      category === c.key
                        ? 'bg-blue-700 text-white'
                        : 'text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-slate-700'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                {!snapshot ? (
                  <button
                    type="button"
                    disabled={isLoadingIndex}
                    onClick={() => void handleLoadIndex()}
                    className="inline-flex items-center gap-1 rounded border border-blue-300 bg-blue-50 px-2 py-0.5 text-[10.5px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                  >
                    {isLoadingIndex ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3 w-3" />
                    )}
                    Load Index
                  </button>
                ) : (
                  <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                    {query.trim() ? `${results.length} match${results.length === 1 ? '' : 'es'}` : 'Ready'}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => setShowHelp((v) => !v)}
                  title="Smart Search operators cheat sheet"
                  className={`rounded p-0.5 transition-colors ${
                    showHelp
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-700 dark:hover:text-slate-200'
                  }`}
                >
                  <HelpCircle className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {showHelp && (
              <div className="border-b border-slate-200 bg-blue-50/50 px-3 py-2 text-[10.5px] dark:border-slate-700 dark:bg-slate-800/60">
                <div className="mb-1 font-semibold text-slate-700 dark:text-slate-200">
                  Smart Search Operators (works in Global Search &amp; all table search boxes)
                </div>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                  {SMART_SEARCH_CHEATSHEET.map((row) => (
                    <div key={row.label} className="flex flex-col">
                      <div>
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {row.label}:
                        </span>{' '}
                        <code className="rounded bg-white/80 px-1 py-0.5 font-mono text-[10px] text-blue-700 dark:bg-slate-900 dark:text-blue-300">
                          {row.example}
                        </code>
                      </div>
                      <span className="text-[9.5px] text-slate-500 dark:text-slate-400">{row.desc}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Results List */}
            <div className="max-h-[60vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {!snapshot ? (
                <div className="px-4 py-6 text-center text-xs text-slate-500">
                  Workspace index is not cached yet. Click <strong>Load Index</strong> (or open any
                  workbench) to enable instant cross-tab record search.
                </div>
              ) : !query.trim() ? (
                <div className="px-4 py-6 text-center text-xs text-slate-500">
                  Type an <strong>Account No.</strong>, <strong>CAN / Alt Account</strong>,{' '}
                  <strong>SOA ID</strong>, <strong>RFP #</strong>, <strong>CV #</strong>, or{' '}
                  <strong>Payee</strong> to list every known record across your permitted tabs.
                </div>
              ) : results.length === 0 ? (
                <div className="px-4 py-6 text-center text-xs text-slate-500">
                  No matching records found for &ldquo;<strong>{query.trim()}</strong>&rdquo;.
                </div>
              ) : (
                results.map((item, idx) => {
                  const isActive = idx === activeIndex;
                  return (
                    <div
                      key={item.id}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => handleOpenItem(item)}
                      className={`flex cursor-pointer items-center justify-between gap-2.5 px-3 py-2 text-xs transition-colors ${
                        isActive
                          ? 'bg-blue-50/80 dark:bg-slate-800'
                          : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2">
                        <span className="mt-0.5 shrink-0">{renderCategoryIcon(item.category)}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[9.5px] font-bold uppercase ${item.tagClass}`}
                            >
                              {item.tag}
                            </span>
                            <span className="truncate font-mono font-semibold text-slate-900 dark:text-slate-100">
                              {item.title}
                            </span>
                            {item.status && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                {item.status}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
                            {item.subtitle}
                          </div>
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        {item.amount && (
                          <span className="font-mono text-[11px] font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                            {item.amount}
                          </span>
                        )}
                        {item.timelineSoa && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpen(false);
                              setTimelineSoa(item.timelineSoa!);
                            }}
                            title="Open SOA Lifecycle & Audit Trail"
                            className="rounded border border-slate-300 bg-white p-1 text-slate-600 hover:border-blue-600 hover:text-blue-700"
                          >
                            <History className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {item.ledgerTarget && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpen(false);
                              setLedgerTarget(item.ledgerTarget!);
                            }}
                            title="Quick Account Ledger Popup"
                            className="rounded border border-blue-200 bg-blue-50 p-1 text-blue-700 hover:bg-blue-100"
                          >
                            <BookOpen className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {item.ledgerTarget &&
                          permissions.canViewAccountLedgerReport &&
                          onOpenAccountLedger && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setOpen(false);
                                onOpenAccountLedger(item.ledgerTarget!.accountNo);
                              }}
                              title="Open full Account Ledger in Reports"
                              className="rounded border border-emerald-200 bg-emerald-50 p-1 text-emerald-700 hover:bg-emerald-100"
                            >
                              <BarChart3 className="h-3.5 w-3.5" />
                            </button>
                          )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Footer Hints */}
            <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-[10px] text-slate-500 dark:border-slate-700 dark:bg-slate-800/80">
              <span>Click row to open in tab · ↑↓ Navigate · Enter Open · Esc Close</span>
              <span className="font-mono">RBAC-Filtered</span>
            </div>
          </div>
        )}
      </div>

      <AccountLedgerPopupModal
        key={ledgerTarget ? `g-ledger-${ledgerTarget.accountNo}-${ledgerTarget.year || ''}` : 'g-ledger-none'}
        target={ledgerTarget}
        snapshot={snapshot}
        onClose={() => setLedgerTarget(null)}
      />

      <SoaLifecycleModal
        soa={timelineSoa}
        snapshot={snapshot}
        dbConfig={dbConfig}
        onClose={() => setTimelineSoa(null)}
      />
    </>
  );
}
