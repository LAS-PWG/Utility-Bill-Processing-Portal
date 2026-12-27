import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Ban,
  BookOpen,
  Calculator,
  CheckCircle2,
  FilePlus2,
  RefreshCw,
  Save,
  Search,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  ForProcessItem,
  SOA_CANCELLED_TYPE,
  SOA_MONTH_OPTIONS,
  SoaFormValues,
  SoaRecord,
  isAutoClosedSoaStatus,
  isCancelledSoaType,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  appendSoaBatchWithAutoAdvance,
  autoProcessAdvanceSoas,
  autoSyncPrfOutboundFeedSilent,
  buildAccountHistoricalLedger,
  cancelSoaRecord,
  classifyBeforeAfterDueMode,
  classifySoaBillingTreatment,
  computeAccountAdvanceSummary,
  computeBeforeAfterDueInfo,
  computeEffectiveSoaTotal,
  computeSoaMathCheck,
  fetchBillingWorkspaceSnapshot,
  findDuplicatesForForm,
  formatPesoDisplay,
  formatSoaTreatmentSummary,
  estimateNextCycleDeferDate,
  findPriorDeferredSoasForAccount,
  generateManualSoaId,
  generateNextAdvanceRfpAndCvNumbers,
  getCachedBillingSnapshot,
  getPreviousBillingPeriod,
  inspectAccountPriorMonths,
  isAutoAdvanceBillingTreatment,
  isOnlinePayMethod,
  lookupRecommendedPayMethod,
  normalizeAccountKey,
  parseMoneyNumber,
  patchSnapshotAfterAppendSoa,
  patchSnapshotAfterAutoAdvance,
  patchSnapshotAfterCancelSoa,
  patchSnapshotAfterUpdateSoa,
  releasePriorDeferredSoasOnNewBill,
  setSoaDeferredStatus,
  updateSoaRecord,
} from '../services/billingService';
import { DatabaseConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID } from '../services/sheetsDatabase';
import { formatDisplayDate, getDueDateUrgency } from '../utils/billingUi';
import { subscribeBillingSnapshotUpdates } from '../utils/snapshotBus';
import { NumericDateInput } from './NumericDateInput';
import { ScannedBillViewer } from './ScannedBillViewer';
import { ToastBanner } from './ToastBanner';
import {
  AccountLedgerPopupModal,
  AccountLedgerPopupTarget,
} from './AccountLedgerPopupModal';
import {
  OperationalDataVersions,
  SoftLockRecord,
  acquireSoftLocks,
  buildForProcessLockKey,
  fetchSoftLocks,
  fetchSoftLocksWithVersions,
  forceReleaseSoftLocks,
  formatConcurrencyConflictMessage,
  getForeignLock,
  hasDataVersionAdvanced,
  isConcurrencyConflictError,
  releaseSoftLocks,
} from '../services/concurrencyService';

interface SoaProcessingWorkbenchProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  canEdit?: boolean;
  canForceUnlock?: boolean;
  canOverrideTotal?: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  experimentalMode?: boolean;
}

type SelectionState =
  | { mode: 'none' }
  | { mode: 'for_process'; item: ForProcessItem; isDuplicatePane: boolean }
  | { mode: 'encoded_soa'; record: SoaRecord }
  | { mode: 'manual' };

type QueueTab = 'for_process' | 'duplicates' | 'encoded';

type RightPaneLayout = 'split' | 'form' | 'scan';

function UrgencyPill({ dueDate }: { dueDate: string | undefined }) {
  const urgency = getDueDateUrgency(dueDate);
  if (!urgency) return null;
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-[10px] font-medium whitespace-nowrap ${
        urgency.kind === 'overdue'
          ? 'border border-red-200 bg-red-50 text-red-700'
          : 'border border-amber-300 bg-amber-50 text-amber-800'
      }`}
    >
      {urgency.label}
    </span>
  );
}

function buildEmptyManualForm(
  existingSoaIds: Set<string>,
  defaultType = 'Bills'
): SoaFormValues {
  const now = new Date();
  const year = String(now.getFullYear());
  const month = SOA_MONTH_OPTIONS[now.getMonth()];
  return {
    soaId: generateManualSoaId(existingSoaIds, year, month),
    type: defaultType,
    year,
    month,
    accountNo: '',
    payee: '',
    site: '',
    dateSubmitted: '',
    link: '',
    developer: '',
    from: '',
    to: '',
    dueDate: '',
    gracePeriod: '',
    consumption: '',
    arrear: '',
    currentDue: '',
    amountBeforeDue: '',
    totalDue: '',
    isOneOff: false,
  };
}

function buildPrefillFormFromForProcess(item: ForProcessItem): SoaFormValues {
  // Never prefill positive arrears into the current month's SOA.Arrear field —
  // positive arrears belong on the prior month's own SOA (handled by the Prior-Month Arrear card).
  const ocrArrearNum = parseMoneyNumber(item.prefillArrear) ?? 0;
  const cleanArrear = ocrArrearNum < -0.005 ? item.prefillArrear : '';
  return {
    soaId: item.requestId || `SOA-${item.inferredYear}-${item.rowIndex}`,
    type: item.inferredType || 'Bills',
    year: item.inferredYear,
    month: item.inferredMonth,
    accountNo: item.accountNo,
    payee: item.payee,
    site: item.site,
    dateSubmitted: item.dateSubmitted,
    link: item.driveLink,
    developer: item.developer,
    from: item.prefillFrom,
    to: item.prefillTo,
    dueDate: item.prefillDueDate,
    gracePeriod: item.prefillGracePeriod,
    consumption: item.prefillConsumption,
    arrear: cleanArrear,
    currentDue: item.prefillCurrentDue,
    amountBeforeDue: item.prefillAmountBeforeDue,
    totalDue: item.prefillTotalDue,
    isOneOff: false,
  };
}

function buildFormFromSoaRecord(record: SoaRecord): SoaFormValues {
  return {
    soaId: record.soaId,
    type: record.type || 'Bills',
    year: record.year,
    month: record.month || SOA_MONTH_OPTIONS[new Date().getMonth()],
    accountNo: record.accountNo,
    payee: record.payee,
    site: record.site,
    dateSubmitted: record.dateSubmitted,
    link: record.link,
    developer: record.developer,
    from: record.from,
    to: record.to,
    dueDate: record.dueDate,
    gracePeriod: record.gracePeriod,
    consumption: record.consumption,
    arrear: record.arrear,
    currentDue: record.currentDue,
    amountBeforeDue: record.amountBeforeDue,
    totalDue: record.totalDue,
    isOneOff: Boolean(record.isOneOff),
  };
}

export function SoaProcessingWorkbench({
  currentUser,
  dbConfig,
  canEdit = true,
  canForceUnlock = false,
  canOverrideTotal = false,
  onRequestConfirm,
  experimentalMode = false,
}: SoaProcessingWorkbenchProps) {
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(() =>
    getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [isLoading, setIsLoading] = useState(() =>
    !getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID)
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [ledgerTarget, setLedgerTarget] = useState<AccountLedgerPopupTarget | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [showCancelledSoa, setShowCancelledSoa] = useState(false);
  const [activeQueueTab, setActiveQueueTab] = useState<QueueTab>(() => {
    const cached = getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID);
    if (cached && cached.forProcessQueue.length === 0 && cached.soaWithoutRfp.length > 0) {
      return 'encoded';
    }
    return 'for_process';
  });

  const [selection, setSelection] = useState<SelectionState>(() => {
    const cached = getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID);
    if (cached) {
      if (cached.forProcessQueue.length > 0) {
        return { mode: 'for_process', item: cached.forProcessQueue[0], isDuplicatePane: false };
      }
      if (cached.soaWithoutRfp.length > 0) {
        return { mode: 'encoded_soa', record: cached.soaWithoutRfp[0] };
      }
    }
    return { mode: 'none' };
  });
  const [form, setForm] = useState<SoaFormValues>(() => {
    const cached = getCachedBillingSnapshot(dbConfig, DEFAULT_OPERATIONAL_SPREADSHEET_ID);
    if (cached) {
      if (cached.forProcessQueue.length > 0) {
        return buildPrefillFormFromForProcess(cached.forProcessQueue[0]);
      }
      if (cached.soaWithoutRfp.length > 0) {
        return buildFormFromSoaRecord(cached.soaWithoutRfp[0]);
      }
    }
    return buildEmptyManualForm(new Set());
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [rightLayout, setRightLayout] = useState<RightPaneLayout>('split');
  const [priorMonthDrafts, setPriorMonthDrafts] = useState<
    Array<{
      id: string;
      month: string;
      year: string;
      amount: string;
      from: string;
      to: string;
      dueDate: string;
      consumption: string;
    }>
  >([]);
  const [showPriorMonthSection, setShowPriorMonthSection] = useState(false);
  const [advanceCreditInput, setAdvanceCreditInput] = useState('');
  const [earlyDiscountInput, setEarlyDiscountInput] = useState('');
  const [pastDuePenaltyInput, setPastDuePenaltyInput] = useState('');
  const [deferNewBillToNextCycle, setDeferNewBillToNextCycle] = useState(false);

  const priorDeferredSoasForForm = useMemo(() => {
    if (!snapshot || selection.mode === 'encoded_soa' || !form.accountNo.trim()) return [];
    return findPriorDeferredSoasForAccount(snapshot, form.accountNo, form.year, form.month);
  }, [snapshot, selection.mode, form.accountNo, form.year, form.month]);

  const isFormOnlineRecommended = useMemo(() => {
    if (!snapshot || !form.payee.trim()) return false;
    const rec = lookupRecommendedPayMethod(form.payee, snapshot.recommendedPayMethodMap);
    return isOnlinePayMethod(rec);
  }, [snapshot, form.payee]);
  const [applyPastDuePenaltyNow, setApplyPastDuePenaltyNow] = useState(false);
  const [adminOverrideUnlocked, setAdminOverrideUnlocked] = useState(false);
  const [aiConflictDismissed, setAiConflictDismissed] = useState(false);
  const [softLocks, setSoftLocks] = useState<SoftLockRecord[]>([]);
  const [unlockingKey, setUnlockingKey] = useState<string | null>(null);

  const softLocksByKey = useMemo(() => {
    const map = new Map<string, SoftLockRecord>();
    for (const l of softLocks) {
      map.set(l.key, l);
    }
    return map;
  }, [softLocks]);

  const snapshotRef = useRef<BillingWorkspaceSnapshot | null>(snapshot);
  snapshotRef.current = snapshot;
  const selectionRef = useRef<SelectionState>(selection);
  selectionRef.current = selection;
  const lastSeenRevRef = useRef<OperationalDataVersions | null>(null);
  const bgRefreshInFlightRef = useRef(false);
  const lastOwnSaveAtRef = useRef(0);

  const syncVersionBaselineSilent = useCallback(() => {
    fetchSoftLocksWithVersions(dbConfig)
      .then((res) => {
        setSoftLocks(res.locks);
        if (res.dataVersions) {
          lastSeenRevRef.current = res.dataVersions;
        }
      })
      .catch(() => {});
  }, [dbConfig]);

  const silentRefreshWorkspace = useCallback(async () => {
    if (bgRefreshInFlightRef.current) return;
    bgRefreshInFlightRef.current = true;
    try {
      const prevSnap = snapshotRef.current;
      const prevForProcessCount = prevSnap?.forProcessQueue.length ?? 0;
      const prevEncodedCount = prevSnap?.soaWithoutRfp.length ?? 0;
      const next = await fetchBillingWorkspaceSnapshot(
        dbConfig,
        DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        { forceRefresh: true }
      );
      setSnapshot(next);

      const prevSel = selectionRef.current;
      let handledNotice = false;
      if (prevSel.mode === 'for_process') {
        const updated = next.forProcessAll.find(
          (i) => i.rowIndex === prevSel.item.rowIndex && i.requestId === prevSel.item.requestId
        );
        if (!updated || updated.alreadyEncodedSoaId) {
          const itemLabel = prevSel.item.accountNo || prevSel.item.requestId || 'Selected bill';
          if (next.forProcessQueue.length > 0) {
            const first = next.forProcessQueue[0];
            setSelection({ mode: 'for_process', item: first, isDuplicatePane: false });
            setForm(buildPrefillFormFromForProcess(first));
          } else if (next.soaWithoutRfp.length > 0) {
            const firstSoa = next.soaWithoutRfp[0];
            setSelection({ mode: 'encoded_soa', record: firstSoa });
            setForm(buildFormFromSoaRecord(firstSoa));
          } else {
            setSelection({ mode: 'none' });
          }
          setStatusNotice(
            `Queue auto-refreshed — ${itemLabel} was just encoded by another user.`
          );
          handledNotice = true;
        } else {
          // Keep user's in-progress form edits intact while refreshing item metadata
          setSelection({
            mode: 'for_process',
            item: updated,
            isDuplicatePane: updated.duplicateMatches.length > 0,
          });
        }
      } else if (prevSel.mode === 'encoded_soa') {
        const updated = next.soaAll.find((r) => r.rowIndex === prevSel.record.rowIndex);
        if (!updated) {
          if (next.forProcessQueue.length > 0) {
            const first = next.forProcessQueue[0];
            setSelection({ mode: 'for_process', item: first, isDuplicatePane: false });
            setForm(buildPrefillFormFromForProcess(first));
          } else if (next.soaWithoutRfp.length > 0) {
            const firstSoa = next.soaWithoutRfp[0];
            setSelection({ mode: 'encoded_soa', record: firstSoa });
            setForm(buildFormFromSoaRecord(firstSoa));
          } else {
            setSelection({ mode: 'none' });
          }
        }
      }

      if (
        !handledNotice &&
        Date.now() - lastOwnSaveAtRef.current > 4000 &&
        (next.forProcessQueue.length !== prevForProcessCount ||
          next.soaWithoutRfp.length !== prevEncodedCount)
      ) {
        setStatusNotice(
          `SOA Intake queue auto-refreshed — ${next.forProcessQueue.length} pending For Process bill(s).`
        );
      }
    } catch {
      // Silent background refresh should never disrupt active work
    } finally {
      bgRefreshInFlightRef.current = false;
    }
  }, [dbConfig]);

  // Poll active soft-locks + lightweight data versions every 30s and on tab return (zero sheet reads unless changed)
  useEffect(() => {
    let active = true;
    const poll = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      fetchSoftLocksWithVersions(dbConfig)
        .then((res) => {
          if (!active) return;
          setSoftLocks(res.locks);
          const snapLoadedMs = snapshotRef.current?.loadedAt
            ? Date.parse(snapshotRef.current.loadedAt)
            : undefined;
          const changed = hasDataVersionAdvanced(
            lastSeenRevRef.current,
            res.dataVersions,
            ['soa', 'rfp'],
            Number.isFinite(snapLoadedMs) ? snapLoadedMs : undefined
          );
          if (res.dataVersions) {
            lastSeenRevRef.current = res.dataVersions;
          }
          if (changed && Date.now() - lastOwnSaveAtRef.current > 4000) {
            void silentRefreshWorkspace();
          }
        })
        .catch(() => {});
    };
    const onVisibilityChange = () => {
      if (typeof document !== 'undefined' && !document.hidden) {
        poll();
      }
    };
    poll();
    const timer = window.setInterval(poll, 30000);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    return () => {
      active = false;
      window.clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    };
  }, [dbConfig, silentRefreshWorkspace]);

  // Acquire & heartbeat soft-lock for the currently selected For_Process item
  const activeForProcessReqId =
    selection.mode === 'for_process' && canEdit ? (selection.item.requestId || '').trim() : '';
  const activeForProcessLabel =
    selection.mode === 'for_process'
      ? `${selection.item.accountNo || selection.item.requestId} (${selection.item.inferredMonth} ${selection.item.inferredYear})`
      : '';

  useEffect(() => {
    if (!activeForProcessReqId) return;
    const lockKey = buildForProcessLockKey(activeForProcessReqId);
    let cancelled = false;
    const claim = () => {
      acquireSoftLocks(dbConfig, {
        items: [{ key: lockKey, scope: 'for_process', label: activeForProcessLabel, mode: 'editing' }],
        ownerUsername: currentUser.username,
        ownerName: currentUser.fullName || currentUser.username,
      })
        .then((res) => {
          if (!cancelled && res.locks) setSoftLocks(res.locks);
        })
        .catch(() => {});
    };
    claim();
    const hb = window.setInterval(claim, 4 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(hb);
      releaseSoftLocks(dbConfig, {
        ownerUsername: currentUser.username,
        keys: [lockKey],
      }).catch(() => {});
    };
  }, [activeForProcessReqId, activeForProcessLabel, dbConfig, currentUser.username, currentUser.fullName]);

  const activeForeignLock = useMemo(() => {
    if (selection.mode !== 'for_process') return null;
    const reqId = (selection.item.requestId || '').trim();
    if (!reqId) return null;
    return getForeignLock(softLocksByKey, buildForProcessLockKey(reqId), currentUser.username);
  }, [selection, softLocksByKey, currentUser.username]);

  const handleForceUnlockItem = async (lock: SoftLockRecord) => {
    setUnlockingKey(lock.key);
    try {
      const nextLocks = await forceReleaseSoftLocks(dbConfig, {
        keys: [lock.key],
        actorUsername: currentUser.username,
      });
      setSoftLocks(nextLocks);
      setStatusNotice(`Force-unlocked "${lock.label}" (was held by ${lock.ownerName || lock.ownerUsername}).`);
      // Re-claim immediately if this is the currently selected item
      if (activeForProcessReqId && buildForProcessLockKey(activeForProcessReqId) === lock.key) {
        const res = await acquireSoftLocks(dbConfig, {
          items: [{ key: lock.key, scope: 'for_process', label: activeForProcessLabel, mode: 'editing' }],
          ownerUsername: currentUser.username,
          ownerName: currentUser.fullName || currentUser.username,
        });
        if (res.locks) setSoftLocks(res.locks);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Failed to force unlock item.');
    } finally {
      setUnlockingKey(null);
    }
  };

  const loadWorkspace = useCallback(
    async (preserveSelection = false, forceRefresh = false) => {
      setIsLoading(true);
      setLoadError(null);
      try {
        const next = await fetchBillingWorkspaceSnapshot(
          dbConfig,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          { forceRefresh }
        );
        setSnapshot(next);
        if (forceRefresh) {
          lastOwnSaveAtRef.current = Date.now();
          syncVersionBaselineSilent();
        }

        if (!preserveSelection) {
          if (next.forProcessQueue.length > 0) {
            const first = next.forProcessQueue[0];
            setSelection({ mode: 'for_process', item: first, isDuplicatePane: false });
            setForm(buildPrefillFormFromForProcess(first));
          } else if (next.soaWithoutRfp.length > 0) {
            const firstSoa = next.soaWithoutRfp[0];
            setSelection({ mode: 'encoded_soa', record: firstSoa });
            setForm(buildFormFromSoaRecord(firstSoa));
          } else {
            setSelection({ mode: 'none' });
          }
        } else {
          // Refresh currently selected item reference if it still exists
          setSelection((prev) => {
            if (prev.mode === 'for_process') {
              const updated = next.forProcessAll.find(
                (i) => i.rowIndex === prev.item.rowIndex && i.requestId === prev.item.requestId
              );
              if (!updated || updated.alreadyEncodedSoaId) {
                return { mode: 'none' };
              }
              return {
                mode: 'for_process',
                item: updated,
                isDuplicatePane: updated.duplicateMatches.length > 0,
              };
            }
            if (prev.mode === 'encoded_soa') {
              const updated = next.soaAll.find((r) => r.rowIndex === prev.record.rowIndex);
              if (!updated) return { mode: 'none' };
              setForm(buildFormFromSoaRecord(updated));
              return { mode: 'encoded_soa', record: updated };
            }
            return prev;
          });
        }
      } catch (err) {
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Unable to load Utility Bill V2027 operational tabs.'
        );
      } finally {
        setIsLoading(false);
      }
    },
    [dbConfig]
  );

  useEffect(() => {
    void loadWorkspace(Boolean(snapshot), false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadWorkspace]);

  // Receive background Migrated_Bills_2026 hydration automatically so Quick Ledgers, Duplicates & Prior-Month checks populate immediately without visiting Reports first
  useEffect(() => {
    return subscribeBillingSnapshotUpdates((updated) => {
      setSnapshot((prev) => {
        if (!prev) return updated;
        if ((updated.migratedAll?.length || 0) > (prev.migratedAll?.length || 0)) {
          return updated;
        }
        return prev;
      });
    });
  }, []);

  const existingSoaIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const r of snapshot?.soaAll || []) {
      if (r.soaId) set.add(r.soaId.trim().toLowerCase());
    }
    return set;
  }, [snapshot]);

  const accountLookupByNorm = useMemo(() => {
    const map = new Map<string, { developer: string; site: string; payee: string }>();
    for (const entry of snapshot?.accountLookups || []) {
      const info = {
        developer: entry.developer,
        site: entry.site,
        payee: entry.payee,
      };
      const primaryKey = normalizeAccountKey(entry.accountNo);
      if (primaryKey) map.set(primaryKey, info);
      if (entry.accountNoAlt) {
        const altKey = normalizeAccountKey(entry.accountNoAlt);
        if (altKey && !map.has(altKey)) map.set(altKey, info);
      }
      for (const linked of entry.linkedAccountNos || []) {
        const lk = normalizeAccountKey(linked);
        if (lk && !map.has(lk)) map.set(lk, info);
      }
    }
    return map;
  }, [snapshot]);

  const payeeSuggestions = useMemo(() => {
    const set = new Set<string>();
    for (const entry of snapshot?.payMethodLookups || []) {
      if (entry.payee) set.add(entry.payee);
    }
    for (const entry of snapshot?.accountLookups || []) {
      if (entry.payee) set.add(entry.payee);
    }
    for (const item of snapshot?.forProcessAll || []) {
      if (item.payee) set.add(item.payee);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [snapshot]);

  const liveRecommendedPayMethod = useMemo(() => {
    if (!snapshot) return '';
    return lookupRecommendedPayMethod(form.payee, snapshot.recommendedPayMethodMap);
  }, [snapshot, form.payee]);

  // Filtered 3 Left Panes
  const q = searchQuery.trim().toLowerCase();

  const filteredForProcess = useMemo(() => {
    const list = snapshot?.forProcessQueue || [];
    if (!q) return list;
    return list.filter(
      (item) =>
        item.accountNo.toLowerCase().includes(q) ||
        item.compositeAccount.toLowerCase().includes(q) ||
        item.site.toLowerCase().includes(q) ||
        item.payee.toLowerCase().includes(q) ||
        item.developer.toLowerCase().includes(q) ||
        item.recommendedPayType.toLowerCase().includes(q) ||
        item.dateSubmitted.toLowerCase().includes(q) ||
        item.inferredMonth.toLowerCase().includes(q) ||
        item.inferredYear.toLowerCase().includes(q) ||
        item.requestId.toLowerCase().includes(q)
    );
  }, [snapshot, q]);

  const filteredDuplicates = useMemo(() => {
    const list = snapshot?.forProcessDuplicates || [];
    if (!q) return list;
    return list.filter(
      (item) =>
        item.accountNo.toLowerCase().includes(q) ||
        item.payee.toLowerCase().includes(q) ||
        item.developer.toLowerCase().includes(q) ||
        item.recommendedPayType.toLowerCase().includes(q) ||
        item.site.toLowerCase().includes(q) ||
        item.dateSubmitted.toLowerCase().includes(q) ||
        item.inferredMonth.toLowerCase().includes(q) ||
        item.inferredYear.toLowerCase().includes(q) ||
        item.requestId.toLowerCase().includes(q) ||
        item.duplicateMatches.some(
          (m) =>
            m.source.toLowerCase().includes(q) || m.referenceId.toLowerCase().includes(q)
        )
    );
  }, [snapshot, q]);

  const filteredEncodedSoa = useMemo(() => {
    const base = (snapshot?.soaWithoutRfp || []).filter((r) =>
      showCancelledSoa ? true : !r.isCancelled
    );
    if (!q) return base;
    return base.filter(
      (r) =>
        r.accountNo.toLowerCase().includes(q) ||
        r.payee.toLowerCase().includes(q) ||
        r.site.toLowerCase().includes(q) ||
        r.dateSubmitted.toLowerCase().includes(q) ||
        r.developer.toLowerCase().includes(q) ||
        r.type.toLowerCase().includes(q) ||
        r.month.toLowerCase().includes(q) ||
        r.year.toLowerCase().includes(q) ||
        r.soaId.toLowerCase().includes(q)
    );
  }, [snapshot, showCancelledSoa, q]);

  const activeEncodedCount = useMemo(
    () => (snapshot?.soaWithoutRfp || []).filter((r) => !r.isCancelled).length,
    [snapshot]
  );

  // Live duplicate check against RFP_Request, Migrated_Bills_2026, and active SOA rows
  const liveDuplicateMatches = useMemo(() => {
    if (selection.mode === 'none') return [];
    const excludeRow =
      selection.mode === 'encoded_soa' ? selection.record.rowIndex : undefined;
    return findDuplicatesForForm(
      snapshot,
      form.accountNo,
      form.year,
      form.month,
      form.type,
      excludeRow
    );
  }, [snapshot, selection, form.accountNo, form.year, form.month, form.type]);

  // Live math sanity check (shared single source of truth):
  // Positive arrears represent an unpaid prior billing month (encoded as its own SOA) and are EXCLUDED from Total Due.
  // Negative arrears (advance/overpayment credits) remain applied to reduce Total Due.
  const mathCheck = useMemo(
    () => computeSoaMathCheck(form.arrear, form.currentDue, form.totalDue, form.amountBeforeDue),
    [form.arrear, form.currentDue, form.totalDue, form.amountBeforeDue]
  );

  const beforeAfterMode = useMemo(
    () =>
      classifyBeforeAfterDueMode({
        currentDue: form.currentDue,
        arrear: form.arrear,
        amountBeforeDue: form.amountBeforeDue,
        totalDue: form.totalDue,
      }),
    [form.currentDue, form.arrear, form.amountBeforeDue, form.totalDue]
  );

  const ocrDetectedPositiveArrear = useMemo(() => {
    if (selection.mode !== 'for_process') return 0;
    const n = parseMoneyNumber(selection.item.prefillArrear) ?? 0;
    return n > 0.005 ? n : 0;
  }, [selection]);

  // Live reconciliation check between AI-read Total Amount (from For_Process) and the live Computed Total Due.
  // Automatically clears once the difference is explained by Prior Month Arrears, Advance Credit,
  // Early-Pay Discount, Past-Due Penalty, Admin Override, or explicit encoder confirmation.
  const aiTotalConflict = useMemo(() => {
    if (selection.mode !== 'for_process' || aiConflictDismissed || isCancelledSoaType(form.type)) {
      return null;
    }
    const rawAiTotal = parseMoneyNumber(selection.item.rawTotalAmount);
    const computedTotal = parseMoneyNumber(form.totalDue);
    if (rawAiTotal === null || computedTotal === null) return null;

    const priorDraftsSum = priorMonthDrafts.reduce(
      (sum, d) => sum + Math.max(0, parseMoneyNumber(d.amount) ?? 0),
      0
    );
    const activePriorArrear =
      priorMonthDrafts.length > 0 ? priorDraftsSum : ocrDetectedPositiveArrear;
    const separatePenalty =
      applyPastDuePenaltyNow
        ? Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0)
        : 0;
    const beforeDueNum = parseMoneyNumber(form.amountBeforeDue);

    // Check every valid reconciliation identity (within ₱0.05 rounding tolerance)
    if (Math.abs(rawAiTotal - computedTotal) <= 0.05) return null;
    if (
      activePriorArrear > 0.005 &&
      Math.abs(rawAiTotal - (computedTotal + activePriorArrear)) <= 0.05
    ) {
      return null;
    }
    if (
      separatePenalty > 0.005 &&
      (Math.abs(rawAiTotal - (computedTotal + separatePenalty)) <= 0.05 ||
        (activePriorArrear > 0.005 &&
          Math.abs(rawAiTotal - (computedTotal + activePriorArrear + separatePenalty)) <= 0.05))
    ) {
      return null;
    }
    if (
      beforeDueNum !== null &&
      beforeDueNum > 0.005 &&
      Math.abs(rawAiTotal - beforeDueNum) <= 0.05
    ) {
      return null;
    }

    const arrearSubtracted =
      activePriorArrear > 0.005 && rawAiTotal > activePriorArrear + 0.005
        ? Number(activePriorArrear.toFixed(2))
        : 0;
    const aiComparableTotal = Number((rawAiTotal - arrearSubtracted).toFixed(2));
    const diff = Number((aiComparableTotal - computedTotal).toFixed(2));
    if (Math.abs(diff) <= 0.05) return null;

    return {
      rawAiTotal,
      arrearSubtracted,
      aiComparableTotal,
      computedTotal,
      diff,
    };
  }, [
    selection,
    aiConflictDismissed,
    form.type,
    form.totalDue,
    form.amountBeforeDue,
    priorMonthDrafts,
    ocrDetectedPositiveArrear,
    applyPastDuePenaltyNow,
    pastDuePenaltyInput,
  ]);

  const priorMonthInspection = useMemo(
    () =>
      inspectAccountPriorMonths(snapshot, {
        accountNo: form.accountNo,
        year: form.year,
        month: form.month,
      }),
    [snapshot, form.accountNo, form.year, form.month]
  );

  const selectionIdentityKey =
    selection.mode === 'for_process'
      ? `fp:${selection.item.rowIndex}:${selection.item.requestId}`
      : selection.mode === 'encoded_soa'
      ? `soa:${selection.record.rowIndex}:${selection.record.soaId}`
      : selection.mode;

  const isBillPastDueToday = useMemo(() => {
    const due = (form.dueDate || '').trim();
    if (!due) return false;
    const today = new Date().toISOString().slice(0, 10);
    return due < today;
  }, [form.dueDate]);

  const shiftIsoByMonths = (iso: string | undefined, monthsBack: number): string => {
    const clean = (iso || '').trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(clean);
    if (!m) return '';
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1 - monthsBack, Number(m[3])));
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString().slice(0, 10);
  };

  useEffect(() => {
    const ocrArrear =
      selection.mode === 'for_process'
        ? Math.max(0, parseMoneyNumber(selection.item.prefillArrear) ?? 0)
        : 0;
    const insp =
      ocrArrear > 0.005
        ? inspectAccountPriorMonths(snapshot, {
            accountNo: form.accountNo,
            year: form.year,
            month: form.month,
          })
        : null;

    if (ocrArrear > 0.005) {
      setShowPriorMonthSection(true);
      if (insp?.recommendation === 'prior_missing') {
        const prev = getPreviousBillingPeriod(form.year, form.month, 1);
        setPriorMonthDrafts([
          {
            id: `pm-auto-${Date.now()}`,
            month: prev?.month || SOA_MONTH_OPTIONS[0],
            year: prev?.year || form.year || String(new Date().getFullYear()),
            amount: ocrArrear.toFixed(2),
            from: shiftIsoByMonths(form.from, 1),
            to: shiftIsoByMonths(form.to, 1),
            dueDate: shiftIsoByMonths(form.dueDate, 1) || form.dueDate || '',
            consumption: '',
          },
        ]);
      } else {
        setPriorMonthDrafts([]);
      }
    } else {
      setPriorMonthDrafts([]);
      setShowPriorMonthSection(false);
    }
    setApplyPastDuePenaltyNow(false);
    setAdminOverrideUnlocked(false);
    setAiConflictDismissed(false);
    const arrearNum = parseMoneyNumber(form.arrear);
    setAdvanceCreditInput(arrearNum !== null && arrearNum < -0.005 ? Math.abs(arrearNum).toFixed(2) : '');
    const baseNet = computeEffectiveSoaTotal(form.arrear, form.currentDue).expectedTotal;
    const befNum = parseMoneyNumber(form.amountBeforeDue);
    const totNum = parseMoneyNumber(form.totalDue);
    if (baseNet !== null && befNum !== null && befNum > 0.005 && baseNet > befNum + 0.005) {
      setEarlyDiscountInput((baseNet - befNum).toFixed(2));
      setPastDuePenaltyInput(
        totNum !== null && totNum > baseNet + 0.05 ? (totNum - baseNet).toFixed(2) : ''
      );
    } else if (
      baseNet !== null &&
      befNum !== null &&
      totNum !== null &&
      Math.abs(befNum - baseNet) <= 0.05 &&
      totNum > befNum + 0.05
    ) {
      setEarlyDiscountInput('');
      setPastDuePenaltyInput((totNum - befNum).toFixed(2));
    } else {
      setEarlyDiscountInput('');
      setPastDuePenaltyInput('');
    }
  }, [selectionIdentityKey]);

  const handleAddPriorMonthDraft = (prefillAmt?: string) => {
    const stepsBack = priorMonthDrafts.length + 1;
    const prev = getPreviousBillingPeriod(form.year, form.month, stepsBack);
    const fallbackYear = form.year || String(new Date().getFullYear());
    const fallbackMonth = prev?.month || SOA_MONTH_OPTIONS[0];
    setPriorMonthDrafts((list) => [
      ...list,
      {
        id: `pm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        month: fallbackMonth,
        year: prev?.year || fallbackYear,
        amount: prefillAmt ?? '',
        from: shiftIsoByMonths(form.from, stepsBack),
        to: shiftIsoByMonths(form.to, stepsBack),
        dueDate: shiftIsoByMonths(form.dueDate, stepsBack) || form.dueDate || '',
        consumption: '',
      },
    ]);
    setShowPriorMonthSection(true);
  };

  // Live billing treatment classification (Standard, Advance Deposit, Partial/Full Advance, Overpayment Credit, Zero Bill)
  const liveTreatmentInfo = useMemo(
    () =>
      classifySoaBillingTreatment({
        type: form.type,
        arrear: form.arrear,
        currentDue: form.currentDue,
        totalDue: form.totalDue,
        isCancelled: isCancelledSoaType(form.type),
      }),
    [form.type, form.arrear, form.currentDue, form.totalDue]
  );

  const liveBeforeAfterInfo = useMemo(
    () =>
      computeBeforeAfterDueInfo({
        amountBeforeDue: form.amountBeforeDue,
        totalDue: form.totalDue,
        dueDate: form.dueDate,
      }),
    [form.amountBeforeDue, form.totalDue, form.dueDate]
  );

  const liveTreatmentSummary = useMemo(
    () => formatSoaTreatmentSummary(liveTreatmentInfo),
    [liveTreatmentInfo]
  );

  // Live account advance/credit pool summary from historical + live ledger
  const accountAdvanceSummary = useMemo(() => {
    if (!snapshot || !form.accountNo.trim()) return null;
    const ledger = buildAccountHistoricalLedger(form.accountNo, snapshot);
    if (ledger.length === 0) return null;
    return computeAccountAdvanceSummary(ledger);
  }, [snapshot, form.accountNo]);

  const unreadableFieldSet = useMemo(() => {
    if (selection.mode !== 'for_process') return new Set<string>();
    return new Set(selection.item.unreadableFields);
  }, [selection]);

  // Handlers for selecting items in panes
  const handleSelectForProcess = (item: ForProcessItem, isDuplicatePane: boolean) => {
    setSelection({ mode: 'for_process', item, isDuplicatePane });
    setForm(buildPrefillFormFromForProcess(item));
    setFormError(null);
    setStatusNotice(null);
  };

  const handleSelectEncodedSoa = (record: SoaRecord) => {
    setSelection({ mode: 'encoded_soa', record });
    setForm(buildFormFromSoaRecord(record));
    setFormError(null);
    setStatusNotice(null);
  };

  const handleStartManualSoa = () => {
    const defaultType = snapshot?.transactionTypes[0] || 'Bills';
    setSelection({ mode: 'manual' });
    setForm(buildEmptyManualForm(existingSoaIdSet, defaultType));
    setFormError(null);
    setStatusNotice(null);
  };

  const updateField = <K extends keyof SoaFormValues>(key: K, value: SoaFormValues[K]) => {
    setForm((prev) => {
      const next = { ...prev, [key]: value };
      // Auto-populate Developer and Payee when Account No matches LUT_Accnts / known accounts
      if (key === 'accountNo') {
        const match = accountLookupByNorm.get(normalizeAccountKey(String(value)));
        if (match) {
          if (!prev.developer.trim() && match.developer) {
            next.developer = match.developer;
          }
          if (!prev.payee.trim() && match.payee) {
            next.payee = match.payee;
          }
          if (!prev.site.trim() && match.site) {
            next.site = match.site;
          }
        }
      }
      // Auto-sync Total Due & Amount Before Due whenever Admin Override is NOT unlocked
      if (!adminOverrideUnlocked && (key === 'currentDue' || key === 'arrear')) {
        const nextCalc = computeEffectiveSoaTotal(next.arrear, next.currentDue);
        const discNum = Math.abs(parseMoneyNumber(earlyDiscountInput) ?? 0);
        const penNum = Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0);
        if (nextCalc.expectedTotal !== null) {
          if (penNum > 0.005 && !applyPastDuePenaltyNow) {
            // Option A: Not past due yet -> store Before Due = Current (- Discount), Total Due = Current + Penalty
            next.amountBeforeDue = Math.max(0, nextCalc.expectedTotal - discNum).toFixed(2);
            next.totalDue = (nextCalc.expectedTotal + penNum).toFixed(2);
          } else {
            next.totalDue = nextCalc.expectedTotal.toFixed(2);
            next.amountBeforeDue =
              discNum > 0.005 ? Math.max(0, nextCalc.expectedTotal - discNum).toFixed(2) : '';
          }
        } else {
          next.totalDue = '';
        }
      }
      return next;
    });
    setFormError(null);
  };

  const validateSoaForm = (): string | null => {
    if (!form.soaId.trim()) return 'SOA ID is required.';
    if (!form.type.trim()) return 'Transaction Type is required.';
    if (!/^\d{4}$/.test(form.year.trim())) return 'Enter a valid 4-digit billing Year.';
    if (!form.month.trim()) return 'Select a billing Month.';
    if (!form.accountNo.trim()) return 'Account No is required.';
    if (!form.payee.trim()) return 'Payee is required.';
    if (!form.developer.trim()) return 'Developer is required.';

    const isCancelled = isCancelledSoaType(form.type);
    if (!isCancelled) {
      if (!form.from.trim()) return 'Billing Cycle From date is required.';
      if (!form.to.trim()) return 'Billing Cycle To date is required.';
      if (!form.dueDate.trim()) return 'Due Date is required.';
      if (parseMoneyNumber(form.currentDue) === null) {
        return 'Enter a valid Current Due amount.';
      }
      if (parseMoneyNumber(form.totalDue) === null) {
        return 'Enter a valid Total Due amount.';
      }
    }
    return null;
  };

  const handleSubmitTransferOrManual = () => {
    const err = validateSoaForm();
    if (err) {
      setFormError(err);
      return;
    }

    const isForProcess = selection.mode === 'for_process';
    const willAutoAdvance =
      !isCancelledSoaType(form.type) &&
      isAutoAdvanceBillingTreatment(liveTreatmentInfo.treatment);
    const advPreview = willAutoAdvance
      ? generateNextAdvanceRfpAndCvNumbers(snapshot, form.dueDate || form.to)
      : null;
    const dupSummary =
      liveDuplicateMatches.length > 0
        ? `WARNING: Duplicate key (${form.accountNo} · ${form.year} · ${form.month} · ${form.type}) found in ${liveDuplicateMatches
            .map((m) => `${m.source} (${m.referenceId})`)
            .join(', ')}.`
        : 'Duplicate check passed (no match in RFP_Request, Migrated_Bills_2026, or active SOA).';

    onRequestConfirm({
      title: isForProcess ? `Transfer ${form.soaId} to SOA` : `Add Manual SOA ${form.soaId}`,
      description: willAutoAdvance
        ? 'Appends this advance-settled SOA and automatically runs it end-to-end through RFP_Request (-ADV RFP & CV, Pay Type = ADVANCE, Paid) and CV_OR (Receipt Type = ADVANCE) using the Due Date.'
        : isForProcess
        ? 'Appends this verified Statement of Account row into the SOA tab of Utility Bill V2027. For_Process is formula-generated and will not be modified.'
        : 'Appends this on-hand utility bill directly into the SOA tab of Utility Bill V2027.',
      details: [
        willAutoAdvance
          ? 'Target: Utility Bill V2027 / SOA + RFP_Request + CV_OR'
          : 'Target: Utility Bill V2027 / SOA',
        `SOA ID: ${form.soaId} · Type: ${form.type}`,
        `Payee: ${form.payee} · Account: ${form.accountNo} (${form.developer})`,
        `Period: ${form.month} ${form.year} · Current Due: ${formatPesoDisplay(form.currentDue)} · Total Due: ${formatPesoDisplay(form.totalDue)}`,
        ...(advPreview
          ? [
              `Auto-Advance RFP & CV: ${advPreview.rfpNo} · ${advPreview.cvNumber} (Pay Type: ADVANCE · OR Type: ADVANCE · All Dates: ${form.dueDate || form.to || 'Today'})`,
            ]
          : []),
        ...(liveTreatmentInfo.treatment !== 'standard'
          ? [
              `Billing Treatment: ${liveTreatmentInfo.label} — ${liveTreatmentSummary}`,
            ]
          : []),
        dupSummary,
      ],
      confirmLabel: willAutoAdvance
        ? isForProcess
          ? 'Transfer & Auto-Process Advance'
          : 'Add & Auto-Process Advance'
        : isForProcess
        ? 'Transfer to SOA'
        : 'Add to SOA',
      tone: liveDuplicateMatches.length > 0 ? 'danger' : 'primary',
      onConfirm: async () => {
        try {
          const validPriorDrafts = priorMonthDrafts.filter(
            (d) => d.month.trim() && d.year.trim() && (parseMoneyNumber(d.amount) ?? 0) > 0.005
          );
          const penaltyAmt = applyPastDuePenaltyNow
            ? Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0)
            : 0;

          const existingIds = new Set<string>(
            (snapshot?.soaAll || []).map((r) => r.soaId.trim().toLowerCase())
          );
          existingIds.add(form.soaId.trim().toLowerCase());

          const formsToSave: SoaFormValues[] = [form];
          const encodedPriorLabels: string[] = [];
          for (const draft of validPriorDrafts) {
            const priorSoaId = generateManualSoaId(existingIds, draft.year, draft.month);
            existingIds.add(priorSoaId.toLowerCase());
            const amtStr = (parseMoneyNumber(draft.amount) ?? 0).toFixed(2);
            formsToSave.push({
              ...form,
              soaId: priorSoaId,
              type: 'Bills',
              year: draft.year.trim(),
              month: draft.month.trim(),
              from: draft.from.trim(),
              to: draft.to.trim(),
              dueDate: draft.dueDate.trim() || form.dueDate,
              consumption: draft.consumption.trim(),
              arrear: '',
              currentDue: amtStr,
              amountBeforeDue: '',
              totalDue: amtStr,
            });
            encodedPriorLabels.push(`${draft.month} ${draft.year} (${formatPesoDisplay(amtStr)})`);
          }

          let penaltyLabel = '';
          if (penaltyAmt > 0.005) {
            const penSoaId = generateManualSoaId(existingIds, form.year, form.month);
            existingIds.add(penSoaId.toLowerCase());
            const penAmtStr = penaltyAmt.toFixed(2);
            const penaltyTypeName =
              (snapshot?.transactionTypes || []).find((t) => /^penalt/i.test(t.trim())) ||
              'Penalties';
            formsToSave.push({
              ...form,
              soaId: penSoaId,
              type: penaltyTypeName,
              consumption: '',
              arrear: '',
              currentDue: penAmtStr,
              amountBeforeDue: '',
              totalDue: penAmtStr,
            });
            penaltyLabel = `${penaltyTypeName} (${formatPesoDisplay(penAmtStr)})`;
          }

          const { rowIndices, autoAdvancedItems } = await appendSoaBatchWithAutoAdvance(
            dbConfig,
            formsToSave,
            snapshot,
            currentUser.username,
            DEFAULT_OPERATIONAL_SPREADSHEET_ID,
            { allowDuplicateOverride: liveDuplicateMatches.length > 0 }
          );
          const autoAdvanced = autoAdvancedItems[0] || null;
          lastOwnSaveAtRef.current = Date.now();

          let workingSnapshot = snapshot;
          if (workingSnapshot) {
            for (let fi = 0; fi < formsToSave.length; fi += 1) {
              workingSnapshot = patchSnapshotAfterAppendSoa(
                dbConfig,
                workingSnapshot,
                formsToSave[fi],
                rowIndices[fi] ?? 2,
                DEFAULT_OPERATIONAL_SPREADSHEET_ID
              );
            }
            if (autoAdvancedItems.length > 0) {
              workingSnapshot = patchSnapshotAfterAutoAdvance(
                dbConfig,
                workingSnapshot,
                autoAdvancedItems,
                DEFAULT_OPERATIONAL_SPREADSHEET_ID
              );
            }
          }
          setPriorMonthDrafts([]);
          setShowPriorMonthSection(false);
          setPastDuePenaltyInput('');
          const shouldDeferNewlySaved = deferNewBillToNextCycle && !autoAdvanced;
          setDeferNewBillToNextCycle(false);

          // Trigger A: Automatically release any prior Deferred (Next Cycle) Online SOAs for this account
          const releasedDeferred = await releasePriorDeferredSoasOnNewBill(
            dbConfig,
            workingSnapshot,
            {
              accountNo: form.accountNo,
              year: form.year,
              month: form.month,
              soaId: form.soaId,
            },
            {
              username: currentUser.username,
              role: currentUser.accessLevel,
            }
          );
          if (releasedDeferred.length > 0 && workingSnapshot) {
            const releasedRows = new Set(releasedDeferred.map((r) => r.rowIndex));
            const releasedSoaIds = new Set(
              releasedDeferred.map((r) => (r.soaId || '').trim().toLowerCase()).filter(Boolean)
            );
            const nextSoaAll = workingSnapshot.soaAll.map((r) =>
              releasedRows.has(r.rowIndex)
                ? {
                    ...r,
                    isDeferred: undefined,
                    isDeferredActive: undefined,
                    isDeferredMatured: undefined,
                    deferUntilDate: undefined,
                    deferReason: undefined,
                    lifecycleStatus:
                      r.lifecycleStatus === 'Deferred (Next Cycle)'
                        ? r.isInOnlinePayment
                          ? ('Queued Online' as const)
                          : ('No RFP' as const)
                        : r.lifecycleStatus,
                  }
                : r
            );
            const nextOnlineRows = (workingSnapshot.onlinePaymentRows || []).map((op) =>
              op.soaId &&
              releasedSoaIds.has(op.soaId.trim().toLowerCase()) &&
              /^deferred|on\s*hold/i.test((op.status || '').trim())
                ? { ...op, status: 'Pending' }
                : op
            );
            workingSnapshot = {
              ...workingSnapshot,
              soaAll: nextSoaAll,
              soaWithoutRfp: nextSoaAll.filter((r) => !r.hasRfp),
              onlinePaymentRows: nextOnlineRows,
            };
          }

          // Optional: Defer newly encoded low-value Online bill to next cycle immediately
          let deferredNewUntil = '';
          if (shouldDeferNewlySaved && workingSnapshot) {
            const newlyCreated = workingSnapshot.soaAll.find((r) => r.rowIndex === rowIndices[0]);
            if (newlyCreated && newlyCreated.requiresDisbursement) {
              const estDate = estimateNextCycleDeferDate(form.to, form.dueDate);
              try {
                await setSoaDeferredStatus(
                  dbConfig,
                  workingSnapshot,
                  newlyCreated,
                  true,
                  {
                    deferUntilDate: estDate,
                    reason: 'Low amount vs online transaction fee — deferred on Bill Intake',
                  },
                  {
                    username: currentUser.username,
                    role: currentUser.accessLevel,
                    moduleSource: 'Bill Intake · Deferred (Next Cycle)',
                  }
                );
                deferredNewUntil = estDate;
                const nextSoaAll = workingSnapshot.soaAll.map((r) =>
                  r.rowIndex === newlyCreated.rowIndex
                    ? {
                        ...r,
                        isDeferred: true,
                        isDeferredActive: true,
                        isDeferredMatured: false,
                        deferUntilDate: estDate,
                        deferReason: 'Low amount vs online transaction fee — deferred on Bill Intake',
                        deferredBy: currentUser.username,
                        lifecycleStatus: 'Deferred (Next Cycle)' as const,
                      }
                    : r
                );
                workingSnapshot = {
                  ...workingSnapshot,
                  soaAll: nextSoaAll,
                  soaWithoutRfp: nextSoaAll.filter((r) => !r.hasRfp),
                };
              } catch {
                // Non-blocking: primary SOA save already succeeded
              }
            }
          }

          if (isForProcess && selection.mode === 'for_process' && selection.item.requestId) {
            void releaseSoftLocks(dbConfig, {
              ownerUsername: currentUser.username,
              keys: [buildForProcessLockKey(selection.item.requestId)],
            });
          }
          syncVersionBaselineSilent();
          const extraParts = [
            ...(encodedPriorLabels.length > 0 ? [`prior month(s): ${encodedPriorLabels.join(', ')}`] : []),
            ...(penaltyLabel ? [`separate ${penaltyLabel} SOA`] : []),
            ...(releasedDeferred.length > 0
              ? [
                  `auto-released ${releasedDeferred.length} prior deferred SOA(s) (${releasedDeferred
                    .map((r) => `${r.month} ${r.year}`)
                    .join(', ')}) for Online consolidation`,
                ]
              : []),
            ...(deferredNewUntil ? [`deferred to next cycle (${deferredNewUntil})`] : []),
          ];
          const priorSuffix = extraParts.length > 0 ? ` + encoded ${extraParts.join(' & ')}` : '';
          setStatusNotice(
            autoAdvanced
              ? `Encoded Advance SOA ${form.soaId} and auto-generated ${autoAdvanced.rfpNo} / ${autoAdvanced.cvNumber} (OR: ADVANCE, Date: ${autoAdvanced.dueDateIso})${priorSuffix}.`
              : isForProcess
              ? `Transferred ${form.soaId} to SOA (encoded by ${currentUser.username})${priorSuffix}.`
              : `Added manual SOA ${form.soaId} to the SOA tab${priorSuffix}.`
          );
          if (workingSnapshot) {
            const next = workingSnapshot;
            setSnapshot(next);
            void autoSyncPrfOutboundFeedSilent(dbConfig, next, {
              username: currentUser.username,
              role: currentUser.accessLevel,
            });
            if (next.forProcessQueue.length > 0) {
              const first = next.forProcessQueue[0];
              setSelection({ mode: 'for_process', item: first, isDuplicatePane: false });
              setForm(buildPrefillFormFromForProcess(first));
            } else if (next.soaWithoutRfp.length > 0) {
              const created =
                next.soaAll.find((r) => r.rowIndex === rowIndices[0]) || next.soaWithoutRfp[0];
              setSelection({ mode: 'encoded_soa', record: created });
              setForm(buildFormFromSoaRecord(created));
            } else {
              setSelection({ mode: 'none' });
            }
          } else {
            await loadWorkspace(false, true);
          }
        } catch (err) {
          if (isConcurrencyConflictError(err)) {
            setFormError(formatConcurrencyConflictMessage(err));
            await loadWorkspace(false, true);
            fetchSoftLocks(dbConfig).then(setSoftLocks).catch(() => {});
            return;
          }
          throw err;
        }
      },
    });
  };

  const handleSaveSoaUpdate = () => {
    if (selection.mode !== 'encoded_soa') return;
    const err = validateSoaForm();
    if (err) {
      setFormError(err);
      return;
    }

    const targetRow = selection.record.rowIndex;
    const willAutoAdvance =
      !isCancelledSoaType(form.type) &&
      !selection.record.hasRfp &&
      isAutoAdvanceBillingTreatment(liveTreatmentInfo.treatment);
    const advPreview = willAutoAdvance
      ? generateNextAdvanceRfpAndCvNumbers(snapshot, form.dueDate || form.to)
      : null;

    onRequestConfirm({
      title: `Update SOA ${form.soaId}`,
      description: willAutoAdvance
        ? `Saves row #${targetRow} in SOA and automatically generates ${advPreview?.rfpNo} / ${advPreview?.cvNumber} + ADVANCE OR in CV_OR using the Due Date.`
        : `Saves your changes to row #${targetRow} of the SOA worksheet in Utility Bill V2027.`,
      details: [
        willAutoAdvance
          ? `Target: Utility Bill V2027 / SOA (Row #${targetRow}) + RFP_Request + CV_OR`
          : `Target: Utility Bill V2027 / SOA (Row #${targetRow})`,
        `Type: ${form.type} · Period: ${form.month} ${form.year}`,
        `Payee: ${form.payee} · Account: ${form.accountNo} (${form.developer})`,
        `Total Due: ${formatPesoDisplay(form.totalDue)}`,
        ...(advPreview
          ? [
              `Auto-Advance RFP & CV: ${advPreview.rfpNo} · ${advPreview.cvNumber} (Pay Type: ADVANCE · OR Type: ADVANCE · All Dates: ${form.dueDate || form.to || 'Today'})`,
            ]
          : []),
        ...(liveTreatmentInfo.treatment !== 'standard'
          ? [
              `Billing Treatment: ${liveTreatmentInfo.label} — ${liveTreatmentSummary}`,
            ]
          : []),
      ],
      confirmLabel: willAutoAdvance ? 'Save & Auto-Process Advance' : 'Save SOA Update',
      tone: 'primary',
      onConfirm: async () => {
        await updateSoaRecord(
          dbConfig,
          targetRow,
          form,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          snapshot?.soaHeaders
        );
        lastOwnSaveAtRef.current = Date.now();
        syncVersionBaselineSilent();
        if (snapshot) {
          let next = patchSnapshotAfterUpdateSoa(
            dbConfig,
            snapshot,
            targetRow,
            form,
            DEFAULT_OPERATIONAL_SPREADSHEET_ID
          );
          let updatedRec = next.soaAll.find((r) => r.rowIndex === targetRow);
          let advSummary = '';
          if (willAutoAdvance && updatedRec && !updatedRec.hasRfp) {
            const advRes = await autoProcessAdvanceSoas(
              dbConfig,
              [updatedRec],
              next,
              currentUser.username,
              DEFAULT_OPERATIONAL_SPREADSHEET_ID
            );
            if (advRes.items.length > 0) {
              next = patchSnapshotAfterAutoAdvance(
                dbConfig,
                next,
                advRes.items,
                DEFAULT_OPERATIONAL_SPREADSHEET_ID
              );
              updatedRec = next.soaAll.find((r) => r.rowIndex === targetRow);
              const firstAdv = advRes.items[0];
              advSummary = ` and auto-generated ${firstAdv.rfpNo} / ${firstAdv.cvNumber} (OR: ADVANCE)`;
            }
          }
          setStatusNotice(`Updated SOA ${form.soaId} (row #${targetRow})${advSummary}.`);
          setSnapshot(next);
          void autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          if (updatedRec) {
            setSelection({ mode: 'encoded_soa', record: updatedRec });
            setForm(buildFormFromSoaRecord(updatedRec));
          }
        } else {
          setStatusNotice(`Updated SOA ${form.soaId} (row #${targetRow}).`);
          await loadWorkspace(true, true);
        }
      },
    });
  };

  const handleCancelEncodedSoa = () => {
    if (selection.mode !== 'encoded_soa') return;
    const record = selection.record;
    onRequestConfirm({
      title: `Cancel SOA ${record.soaId}`,
      description:
        'Marks this SOA record Type as "Cancelled" in Google Sheets while preserving the row for audit history. Cancelled SOAs are excluded from duplicate checks.',
      details: [
        `Target: Utility Bill V2027 / SOA (Row #${record.rowIndex})`,
        `Account: ${record.accountNo} · ${record.month} ${record.year}`,
        `Current Type: ${record.type} → New Type: ${SOA_CANCELLED_TYPE}`,
      ],
      confirmLabel: 'Mark as Cancelled',
      tone: 'danger',
      onConfirm: async () => {
        await cancelSoaRecord(
          dbConfig,
          record.rowIndex,
          DEFAULT_OPERATIONAL_SPREADSHEET_ID,
          snapshot?.soaHeaders
        );
        lastOwnSaveAtRef.current = Date.now();
        syncVersionBaselineSilent();
        setStatusNotice(`Marked SOA ${record.soaId} as Cancelled.`);
        if (snapshot) {
          const next = patchSnapshotAfterCancelSoa(
            dbConfig,
            snapshot,
            record.rowIndex,
            DEFAULT_OPERATIONAL_SPREADSHEET_ID
          );
          setSnapshot(next);
          void autoSyncPrfOutboundFeedSilent(dbConfig, next, {
            username: currentUser.username,
            role: currentUser.accessLevel,
          });
          const updatedRec = next.soaAll.find((r) => r.rowIndex === record.rowIndex);
          if (updatedRec) {
            setSelection({ mode: 'encoded_soa', record: updatedRec });
            setForm(buildFormFromSoaRecord(updatedRec));
          }
        } else {
          await loadWorkspace(true, true);
        }
      },
    });
  };

  const formSubmitRef = useRef<() => void>(() => {});

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (selection.mode === 'none') return;
        if (document.querySelector('[data-confirm-modal="true"]')) return;
        e.preventDefault();
        formSubmitRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection.mode]);

  const transactionTypeOptions = useMemo(() => {
    const base = snapshot?.transactionTypes || [
      'Bills',
      'Transfer Fee',
      'Transaction Fee',
      'Recon Fee',
      'Membership Fee',
      'Surcharge',
      'Penalties',
      'SD Update',
      'LBC',
    ];
    const set = new Set<string>(base);
    if (form.type && !set.has(form.type)) {
      set.add(form.type);
    }
    const hasCancelOption = Array.from(set).some((t) => isCancelledSoaType(t));
    if (!hasCancelOption) {
      set.add(SOA_CANCELLED_TYPE);
    }
    return Array.from(set);
  }, [snapshot, form.type]);

  const viewerTitle =
    selection.mode === 'for_process'
      ? `${selection.item.accountNo} — ${selection.item.payee || selection.item.site}`
      : selection.mode === 'encoded_soa'
      ? `${selection.record.soaId} — ${selection.record.accountNo}`
      : selection.mode === 'manual'
      ? `Manual Bill — ${form.accountNo || 'On-Hand Statement'}`
      : 'Scanned Bill Viewer';

  const viewerSubtitle =
    selection.mode === 'for_process'
      ? `${selection.item.requestId} · ${selection.item.compositeAccount}`
      : selection.mode === 'encoded_soa'
      ? `${selection.record.month} ${selection.record.year} · ${selection.record.type}`
      : undefined;

  return (
    <main className="mx-auto flex max-w-[1680px] flex-col px-4 py-4 lg:h-[calc(100vh-4rem)] lg:px-6">
      {/* Compact Workbench Header Toolbar */}
      <header
        className={
          experimentalMode
            ? 'exp-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 shrink-0'
            : 'flex flex-col justify-between gap-3 border-b border-slate-200 pb-3.5 md:flex-row md:items-center shrink-0'
        }
      >
        <div className="min-w-0">
          {experimentalMode ? (
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-blue-200/80 bg-blue-50 text-blue-700 dark:border-blue-800/60 dark:bg-blue-950/50 dark:text-blue-400">
                <FilePlus2 className="h-4 w-4" />
              </div>
              <h1 className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 sm:text-lg">
                Bill Intake
              </h1>
            </div>
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="font-display text-lg font-semibold tracking-tight text-slate-900">
                SOA Processing
              </h1>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                <span>{snapshot ? snapshot.forProcessQueue.length : '—'} For Process</span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    (snapshot?.forProcessDuplicates.length || 0) > 0
                      ? 'font-medium text-amber-700'
                      : undefined
                  }
                >
                  {snapshot ? snapshot.forProcessDuplicates.length : '—'} Duplicates
                </span>
                <span aria-hidden="true">·</span>
                <span>{snapshot ? activeEncodedCount : '—'} Encoded (No RFP)</span>
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => void loadWorkspace(true, true)}
            disabled={isLoading}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Sync
          </button>

          {canEdit && (
            <button
              type="button"
              onClick={handleStartManualSoa}
              className={
                experimentalMode
                  ? 'inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0 sm:text-[13px] dark:bg-blue-600 dark:hover:bg-blue-500'
                  : 'inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap shrink-0'
              }
            >
              <FilePlus2 className={experimentalMode ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
              Encode Paper Bill
            </button>
          )}
        </div>
      </header>

      {/* Inline Feedback Banner (errors only; success notices use non-blocking ToastBanner) */}
      {loadError && (
        <div
          role="alert"
          className="mt-3 flex items-center justify-between gap-4 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800 shrink-0"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void loadWorkspace(false, true)}
            className="font-medium underline underline-offset-2 whitespace-nowrap"
          >
            Retry
          </button>
        </div>
      )}

      {/* TABBED QUEUE + SPLIT EDITOR WORKBENCH GRID */}
      <div className="mt-3.5 grid min-h-0 flex-1 grid-cols-1 gap-4 lg:grid-cols-[380px_minmax(0,1fr)] xl:grid-cols-[420px_minmax(0,1fr)]">
        {/* LEFT COLUMN: FULL-HEIGHT TABBED QUEUE PANEL */}
        <aside
          aria-label="Billing queues"
          className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
        >
          {/* Search + 3-Tab Segmented Switcher Header */}
          <div className="border-b border-slate-200 bg-slate-50 p-3 shrink-0">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search biller, developer, account, month..."
                aria-label="Search queues"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  title="Clear search"
                  className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {/* 3-Tab Segmented Switcher */}
            <div
              role="tablist"
              aria-label="Queue categories"
              className="mt-2.5 grid grid-cols-3 gap-1 rounded-md border border-slate-200 bg-slate-100 p-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeQueueTab === 'for_process'}
                onClick={() => setActiveQueueTab('for_process')}
                className={`flex items-center justify-center gap-1 rounded px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  activeQueueTab === 'for_process'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>For Process</span>
                <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                  {filteredForProcess.length}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeQueueTab === 'duplicates'}
                onClick={() => setActiveQueueTab('duplicates')}
                className={`flex items-center justify-center gap-1 rounded px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  activeQueueTab === 'duplicates'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>Duplicates</span>
                <span
                  className={`font-mono text-[10px] tabular-nums ${
                    filteredDuplicates.length > 0
                      ? 'font-semibold text-amber-700'
                      : 'text-slate-500'
                  }`}
                >
                  {filteredDuplicates.length}
                </span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeQueueTab === 'encoded'}
                onClick={() => setActiveQueueTab('encoded')}
                className={`flex items-center justify-center gap-1 rounded px-2 py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                  activeQueueTab === 'encoded'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span>Encoded</span>
                <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                  {filteredEncodedSoa.length}
                </span>
              </button>
            </div>

            {(!experimentalMode || activeQueueTab === 'encoded') && (
              <div className="mt-2 flex items-center justify-between gap-2 px-0.5 text-[11px] text-slate-400">
                {!experimentalMode ? <span>Sorted by Biller · Developer</span> : <span />}
                {activeQueueTab === 'encoded' && (
                <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-slate-600 select-none">
                  <input
                    type="checkbox"
                    checked={showCancelledSoa}
                    onChange={(e) => setShowCancelledSoa(e.target.checked)}
                    className="h-3 w-3 rounded border-slate-300 accent-blue-700"
                  />
                  Show cancelled
                </label>
              )}
              </div>
            )}
          </div>

          {/* Active Tab Full-Height Queue List */}
          <div className="min-h-0 flex-1 divide-y divide-slate-100 overflow-y-auto">
            {activeQueueTab === 'for_process' && (
              <>
                {isLoading && !snapshot ? (
                  <div className="space-y-2 p-3.5">
                    <div className="h-14 animate-pulse rounded bg-slate-100" />
                    <div className="h-14 animate-pulse rounded bg-slate-100" />
                    <div className="h-14 animate-pulse rounded bg-slate-100" />
                  </div>
                ) : filteredForProcess.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs text-slate-500">
                    {q
                      ? 'No For Process requests match your search.'
                      : 'All web app submissions have been transferred or flagged.'}
                  </div>
                ) : (
                  filteredForProcess.map((item) => {
                    const isSelected =
                      selection.mode === 'for_process' &&
                      !selection.isDuplicatePane &&
                      selection.item.rowIndex === item.rowIndex;
                    const foreignLock = item.requestId
                      ? getForeignLock(
                          softLocksByKey,
                          buildForProcessLockKey(item.requestId),
                          currentUser.username
                        )
                      : null;

                    return (
                      <button
                        key={`fp-${item.rowIndex}-${item.requestId}`}
                        type="button"
                        onClick={() => handleSelectForProcess(item, false)}
                        className={`block w-full px-3.5 py-2.5 text-left transition-colors ${
                          isSelected
                            ? 'bg-blue-50/80 ring-1 ring-inset ring-blue-200'
                            : foreignLock
                            ? 'bg-amber-50/40 hover:bg-amber-50/70'
                            : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-mono text-xs font-semibold text-slate-900">
                            {item.accountNo || item.compositeAccount}
                          </span>
                          <span className="text-[11px] font-medium text-slate-600 tabular-nums whitespace-nowrap shrink-0">
                            {[item.inferredMonth, item.inferredYear].filter(Boolean).join(' ') || 'Period blank'}
                          </span>
                        </div>
                        {foreignLock && (
                          <div className="mt-1 flex items-center gap-1 text-[10.5px] font-semibold text-amber-800">
                            <span className="inline-flex items-center rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5">
                              In use by {foreignLock.ownerName || foreignLock.ownerUsername}
                            </span>
                          </div>
                        )}
                        <div className="mt-0.5 flex items-baseline justify-between gap-2 text-xs">
                          <span className="truncate text-slate-700">
                            {item.payee || 'Utility Statement'}
                          </span>
                          <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                            {item.developer || item.site}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-1.5 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span
                              className={
                                isOnlinePayMethod(item.recommendedPayType)
                                  ? 'font-medium text-emerald-700'
                                  : item.recommendedPayType
                                  ? 'font-medium text-slate-600'
                                  : 'text-slate-400'
                              }
                            >
                              {item.recommendedPayType || 'Unassigned'}
                            </span>
                            {item.dateSubmitted && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-mono text-slate-500 tabular-nums whitespace-nowrap">
                                  Submitted {formatDisplayDate(item.dateSubmitted)}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <UrgencyPill dueDate={item.prefillDueDate} />
                            {item.unreadableFields.length > 0 && (
                              <span className="font-medium text-amber-700 tabular-nums">
                                {item.unreadableFields.length} unreadable
                              </span>
                            )}
                            {item.hasMathWarning && (
                              <span className="font-medium text-red-700">AI ≠ Computed</span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </>
            )}

            {activeQueueTab === 'duplicates' && (
              <>
                {filteredDuplicates.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs text-slate-500">
                    {q
                      ? 'No duplicates match your search.'
                      : 'No duplicate matches in RFP_Request, Migrated_Bills_2026, or SOA.'}
                  </div>
                ) : (
                  filteredDuplicates.map((item) => {
                    const isSelected =
                      selection.mode === 'for_process' &&
                      selection.isDuplicatePane &&
                      selection.item.rowIndex === item.rowIndex;
                    const primaryMatch = item.duplicateMatches[0];

                    return (
                      <button
                        key={`dup-${item.rowIndex}-${item.requestId}`}
                        type="button"
                        onClick={() => handleSelectForProcess(item, true)}
                        className={`block w-full px-3.5 py-2.5 text-left transition-colors ${
                          isSelected
                            ? 'bg-amber-50/90 ring-1 ring-inset ring-amber-300'
                            : 'hover:bg-amber-50/40'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate font-mono text-xs font-semibold text-slate-900">
                            {item.accountNo}
                          </span>
                          <span className="text-[11px] font-medium text-slate-600 tabular-nums whitespace-nowrap shrink-0">
                            {[item.inferredMonth, item.inferredYear].filter(Boolean).join(' ') || 'Period blank'}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-baseline justify-between gap-2 text-xs">
                          <span className="truncate text-slate-700">
                            {item.payee || item.site}
                          </span>
                          <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                            {item.developer || item.site}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center justify-between gap-2 text-[11px]">
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={
                                isOnlinePayMethod(item.recommendedPayType)
                                  ? 'font-medium text-emerald-700'
                                  : item.recommendedPayType
                                  ? 'font-medium text-slate-600'
                                  : 'text-slate-400'
                              }
                            >
                              {item.recommendedPayType || 'Unassigned'}
                            </span>
                            {item.dateSubmitted && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-mono text-slate-500 tabular-nums">
                                  Sub {formatDisplayDate(item.dateSubmitted)}
                                </span>
                              </>
                            )}
                          </div>
                          {primaryMatch && (
                            <p className="truncate font-medium text-amber-800">
                              Exists in {primaryMatch.source} · {primaryMatch.referenceId}
                              {item.duplicateMatches.length > 1
                                ? ` (+${item.duplicateMatches.length - 1} more)`
                                : ''}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })
                )}
              </>
            )}

            {activeQueueTab === 'encoded' && (
              <>
                {filteredEncodedSoa.length === 0 ? (
                  <div className="px-4 py-10 text-center text-xs text-slate-500">
                    {q
                      ? 'No encoded SOAs match your search.'
                      : 'No encoded SOAs awaiting RFP yet.'}
                  </div>
                ) : (
                  filteredEncodedSoa.map((record) => {
                    const isSelected =
                      selection.mode === 'encoded_soa' &&
                      selection.record.rowIndex === record.rowIndex;

                    return (
                      <button
                        key={`soa-${record.rowIndex}-${record.soaId}`}
                        type="button"
                        onClick={() => handleSelectEncodedSoa(record)}
                        className={`block w-full px-3.5 py-2.5 text-left transition-colors ${
                          isSelected
                            ? 'bg-blue-50/80 ring-1 ring-inset ring-blue-200'
                            : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-baseline justify-between gap-2">
                          <div className="flex items-baseline gap-1.5 min-w-0">
                            <span className="truncate font-mono text-xs font-semibold text-slate-900">
                              {record.accountNo}
                            </span>
                            <span className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap shrink-0">
                              · {record.month} {record.year}
                            </span>
                          </div>
                          <span
                            className={`font-mono text-xs font-semibold tabular-nums whitespace-nowrap shrink-0 ${
                              record.isCancelled
                                ? 'text-slate-400 line-through'
                                : 'text-slate-900'
                            }`}
                          >
                            {formatPesoDisplay(record.totalDue)}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-baseline justify-between gap-2 text-xs">
                          <span className="truncate text-slate-700">
                            {record.payee || record.type}
                          </span>
                          <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">
                            {record.developer}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span
                              className={
                                record.isCancelled
                                  ? 'font-semibold text-red-700'
                                  : 'font-medium text-slate-600'
                              }
                            >
                              {record.type}
                            </span>
                            {record.billingTreatment === 'full_advance' && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-semibold text-emerald-700">Settled via Adv.</span>
                              </>
                            )}
                            {record.billingTreatment === 'overpayment_credit' && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-semibold text-blue-700">
                                  Credit Carryover ({formatPesoDisplay(record.creditRemaining)})
                                </span>
                              </>
                            )}
                            {record.billingTreatment === 'zero_bill' && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-semibold text-slate-600">Zero Bill</span>
                              </>
                            )}
                            {record.billingTreatment === 'partial_advance' && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-medium text-blue-700">Partial Adv.</span>
                              </>
                            )}
                            {record.billingTreatment === 'advance_deposit' && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span className="font-medium text-emerald-700">Advance Pay</span>
                              </>
                            )}
                            {record.recommendedPayType && record.requiresDisbursement && (
                              <>
                                <span className="text-slate-300" aria-hidden="true">·</span>
                                <span
                                  className={
                                    isOnlinePayMethod(record.recommendedPayType)
                                      ? 'font-medium text-emerald-700'
                                      : 'text-slate-500'
                                  }
                                >
                                  {record.recommendedPayType}
                                </span>
                              </>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 font-mono tabular-nums whitespace-nowrap">
                            {!record.isCancelled &&
                              !isAutoClosedSoaStatus(record.lifecycleStatus) && (
                                <UrgencyPill dueDate={record.dueDate} />
                              )}
                            {record.dateSubmitted && <span>Sub {formatDisplayDate(record.dateSubmitted)}</span>}
                            {record.dateSubmitted && record.dueDate && (
                              <span className="text-slate-300" aria-hidden="true">·</span>
                            )}
                            {record.dueDate && <span>Due {formatDisplayDate(record.dueDate)}</span>}
                          </div>
                        </div>
                      </button>
                    );
                  })
                )}
              </>
            )}
          </div>
        </aside>

        {/* RIGHT MAIN PANE (PANE 4): SOA DETAILS & SCANNED BILL VIEWER */}
        <section
          aria-label="SOA detail editor and scanned bill viewer"
          className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-200 bg-white"
        >
          {selection.mode === 'none' ? (
            <div className="flex h-full min-h-[420px] flex-col items-center justify-center p-10 text-center">
              <p className="font-display text-base font-semibold text-slate-900">
                Select a Request or Encoded SOA
              </p>
              <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-500">
                Choose an item from <span className="font-medium text-slate-700">For Process</span>{' '}
                to prefill and transfer to SOA, review a flagged{' '}
                <span className="font-medium text-slate-700">Duplicate</span>, update an{' '}
                <span className="font-medium text-slate-700">Encoded SOA</span>, or add an on-hand
                utility bill manually.
              </p>
              <button
                type="button"
                onClick={handleStartManualSoa}
                className="mt-5 inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-xs font-medium text-white hover:bg-slate-800"
              >
                <FilePlus2 className="h-3.5 w-3.5" />
                Add Manual On-Hand SOA
              </button>
            </div>
          ) : (
            <>
              {/* Main Pane Context & Actions Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-5 py-3 shrink-0">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-slate-900">
                      {selection.mode === 'for_process'
                        ? selection.isDuplicatePane
                          ? 'Duplicate Review · Transfer to SOA'
                          : 'Transfer Request to SOA'
                        : selection.mode === 'encoded_soa'
                        ? 'Encoded SOA Details'
                        : 'Manual On-Hand SOA Entry'}
                    </h2>
                    {selection.mode === 'encoded_soa' && selection.record.isCancelled && (
                      <span className="text-xs font-semibold text-red-700">· Cancelled</span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-slate-500">
                    {selection.mode === 'for_process' && (
                      <>
                        <span className="font-mono">{selection.item.requestId}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>{selection.item.payee || selection.item.site}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span
                          className={
                            isOnlinePayMethod(selection.item.recommendedPayType)
                              ? 'font-medium text-emerald-700'
                              : selection.item.recommendedPayType
                              ? 'font-medium text-slate-700'
                              : 'text-slate-400'
                          }
                        >
                          {selection.item.recommendedPayType || 'Pay Method Unassigned'}
                        </span>
                        {selection.item.dateSubmitted && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              Submitted {formatDisplayDate(selection.item.dateSubmitted)}
                            </span>
                          </>
                        )}
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="tabular-nums">For_Process Row #{selection.item.rowIndex}</span>
                        {activeForeignLock && (
                          <span className="ml-2 inline-flex items-center gap-1.5 rounded border border-amber-300 bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">
                            In use by {activeForeignLock.ownerName || activeForeignLock.ownerUsername}
                            {canForceUnlock && (
                              <button
                                type="button"
                                disabled={unlockingKey === activeForeignLock.key}
                                onClick={() => void handleForceUnlockItem(activeForeignLock)}
                                className="ml-1 rounded bg-amber-700 px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-amber-800 disabled:opacity-50"
                              >
                                {unlockingKey === activeForeignLock.key ? 'Unlocking…' : 'Force Unlock'}
                              </button>
                            )}
                          </span>
                        )}
                      </>
                    )}
                    {selection.mode === 'encoded_soa' && (
                      <>
                        <span className="font-mono">{selection.record.soaId}</span>
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span className="tabular-nums">SOA Row #{selection.record.rowIndex}</span>
                        {selection.record.dateSubmitted && (
                          <>
                            <span className="mx-1.5" aria-hidden="true">·</span>
                            <span className="tabular-nums">
                              Submitted {formatDisplayDate(selection.record.dateSubmitted)}
                            </span>
                          </>
                        )}
                        <span className="mx-1.5" aria-hidden="true">·</span>
                        <span>No RFP linked</span>
                      </>
                    )}
                    {selection.mode === 'manual' &&
                      'Direct entry for on-hand utility bills not submitted via the web app'}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {/* Layout Switcher */}
                  <div className="inline-flex rounded-md border border-slate-200 bg-slate-100 p-0.5">
                    {(
                      [
                        { key: 'split', label: 'Split' },
                        { key: 'form', label: 'Form' },
                        { key: 'scan', label: 'Scan' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setRightLayout(opt.key)}
                        className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                          rightLayout === opt.key
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {selection.mode === 'for_process' && (
                    <button
                      type="button"
                      onClick={handleSubmitTransferOrManual}
                      className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                    >
                      {liveDuplicateMatches.length > 0 ? 'Transfer Override' : 'Transfer to SOA'}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  )}

                  {selection.mode === 'manual' && (
                    <>
                      <button
                        type="button"
                        onClick={() => setSelection({ mode: 'none' })}
                        className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={handleSubmitTransferOrManual}
                        className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                      >
                        <Save className="h-3.5 w-3.5" />
                        Add to SOA
                      </button>
                    </>
                  )}

                  {selection.mode === 'encoded_soa' && (
                    <>
                      {!selection.record.isCancelled && (
                        <button
                          type="button"
                          onClick={handleCancelEncodedSoa}
                          className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-white px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          Cancel SOA
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleSaveSoaUpdate}
                        className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                      >
                        <Save className="h-3.5 w-3.5" />
                        Save Update
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Split Workspace Body: Form + Scanned Bill Viewer */}
              <div
                className={`grid min-h-0 flex-1 grid-cols-1 ${
                  rightLayout === 'split' ? 'xl:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)]' : ''
                }`}
              >
                {/* LEFT HALF OF MAIN PANE: SOA ENCODING / UPDATE FORM + STICKY FOOTER */}
                {rightLayout !== 'scan' && (() => {
                  formSubmitRef.current =
                    selection.mode === 'encoded_soa'
                      ? handleSaveSoaUpdate
                      : handleSubmitTransferOrManual;

                  return (
                    <div className="flex min-h-0 flex-col">
                      <div className="min-h-0 flex-1 overflow-y-auto p-5">
                    {/* Duplicate Detection Alert */}
                    {liveDuplicateMatches.length > 0 && (
                      <div
                        role="alert"
                        className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
                      >
                        <div className="flex items-start gap-2.5">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                          <div className="min-w-0">
                            <p className="font-semibold text-amber-950">
                              Duplicate Combination Detected ({form.accountNo} · {form.year} ·{' '}
                              {form.month} · {form.type})
                            </p>
                            <ul className="mt-1 space-y-0.5 text-amber-900">
                              {liveDuplicateMatches.map((m, idx) => (
                                <li key={`${m.source}-${m.rowIndex}-${idx}`}>
                                  Found in <span className="font-mono font-medium">{m.source}</span>{' '}
                                  — Ref <span className="font-mono">{m.referenceId}</span> (Row #
                                  {m.rowIndex})
                                </li>
                              ))}
                            </ul>
                            <p className="mt-1.5 text-[11px] text-amber-800">
                              If this is a separate charge (e.g., Surcharge, Recon Fee, Penalties),
                              change Transaction Type below to clear the duplicate flag.
                            </p>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* AI Read vs. Computed Total Reconciliation Alert (For_Process) */}
                    {aiTotalConflict && (
                      <div
                        role="status"
                        className="mb-4 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950"
                      >
                        <div className="flex items-start gap-2.5">
                          <Calculator className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="font-semibold text-amber-950">
                                AI Read Total vs. Computed Total Conflict
                              </p>
                              <span className="rounded border border-amber-300 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-amber-900">
                                Diff: {aiTotalConflict.diff >= 0 ? '+' : ''}
                                {formatPesoDisplay(aiTotalConflict.diff)}
                              </span>
                            </div>
                            <p className="mt-1 text-amber-900 leading-relaxed">
                              {aiTotalConflict.arrearSubtracted > 0 ? (
                                <>
                                  AI read Total{' '}
                                  <strong className="font-mono tabular-nums">
                                    {formatPesoDisplay(aiTotalConflict.rawAiTotal)}
                                  </strong>{' '}
                                  (less Prior Arrear{' '}
                                  <span className="font-mono tabular-nums">
                                    {formatPesoDisplay(aiTotalConflict.arrearSubtracted)}
                                  </span>{' '}
                                  ={' '}
                                  <strong className="font-mono tabular-nums">
                                    {formatPesoDisplay(aiTotalConflict.aiComparableTotal)}
                                  </strong>
                                  )
                                </>
                              ) : (
                                <>
                                  AI read Total Due{' '}
                                  <strong className="font-mono tabular-nums">
                                    {formatPesoDisplay(aiTotalConflict.aiComparableTotal)}
                                  </strong>
                                </>
                              )}
                              , while Computed Total is{' '}
                              <strong className="font-mono tabular-nums">
                                {formatPesoDisplay(aiTotalConflict.computedTotal)}
                              </strong>
                              . Total Due is currently using the Computed value — verify against the scanned bill and pick how to reconcile:
                            </p>
                            <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                              {aiTotalConflict.diff > 0 ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const credit = Math.abs(
                                        Math.min(0, parseMoneyNumber(form.arrear) ?? 0)
                                      );
                                      const nextCurrent = Number(
                                        (aiTotalConflict.aiComparableTotal + credit).toFixed(2)
                                      );
                                      updateField('currentDue', nextCurrent.toFixed(2));
                                    }}
                                    className="rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                                  >
                                    Use AI as Current ({formatPesoDisplay(aiTotalConflict.aiComparableTotal)})
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleAddPriorMonthDraft(aiTotalConflict.diff.toFixed(2))
                                    }
                                    className="rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                                  >
                                    + Add {formatPesoDisplay(aiTotalConflict.diff)} Prior Arrear
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const pen = aiTotalConflict.diff;
                                      const nextApplyNow = isBillPastDueToday;
                                      setPastDuePenaltyInput(pen.toFixed(2));
                                      setApplyPastDuePenaltyNow(nextApplyNow);
                                      const base = computeEffectiveSoaTotal(
                                        form.arrear,
                                        form.currentDue
                                      ).expectedTotal;
                                      const disc = Math.abs(parseMoneyNumber(earlyDiscountInput) ?? 0);
                                      if (base !== null) {
                                        if (!nextApplyNow) {
                                          setForm((prev) => ({
                                            ...prev,
                                            amountBeforeDue: Math.max(0, base - disc).toFixed(2),
                                            totalDue: (base + pen).toFixed(2),
                                          }));
                                        } else {
                                          setForm((prev) => ({
                                            ...prev,
                                            amountBeforeDue:
                                              disc > 0.005 ? Math.max(0, base - disc).toFixed(2) : '',
                                            totalDue: base.toFixed(2),
                                          }));
                                        }
                                      }
                                      setFormError(null);
                                    }}
                                    className="rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                                  >
                                    Set {formatPesoDisplay(aiTotalConflict.diff)} Past-Due Penalty
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const credit = Math.abs(
                                        Math.min(0, parseMoneyNumber(form.arrear) ?? 0)
                                      );
                                      const nextCurrent = Number(
                                        (aiTotalConflict.aiComparableTotal + credit).toFixed(2)
                                      );
                                      updateField('currentDue', nextCurrent.toFixed(2));
                                    }}
                                    className="rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                                  >
                                    Use AI as Current ({formatPesoDisplay(aiTotalConflict.aiComparableTotal)})
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const existingCredit = Math.abs(
                                        Math.min(0, parseMoneyNumber(form.arrear) ?? 0)
                                      );
                                      const nextCredit = Number(
                                        (existingCredit + Math.abs(aiTotalConflict.diff)).toFixed(2)
                                      );
                                      setAdvanceCreditInput(nextCredit.toFixed(2));
                                      updateField('arrear', (-nextCredit).toFixed(2));
                                    }}
                                    className="rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                                  >
                                    Apply {formatPesoDisplay(Math.abs(aiTotalConflict.diff))} Advance Credit
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const disc = Math.abs(aiTotalConflict.diff);
                                      setEarlyDiscountInput(disc.toFixed(2));
                                      updateField(
                                        'amountBeforeDue',
                                        Math.max(0, aiTotalConflict.aiComparableTotal).toFixed(2)
                                      );
                                    }}
                                    className="rounded border border-amber-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-100"
                                  >
                                    Apply {formatPesoDisplay(Math.abs(aiTotalConflict.diff))} Early Discount
                                  </button>
                                </>
                              )}
                              {canOverrideTotal && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAdminOverrideUnlocked(true);
                                    setForm((prev) => ({
                                      ...prev,
                                      totalDue: aiTotalConflict.aiComparableTotal.toFixed(2),
                                    }));
                                    setFormError(null);
                                  }}
                                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                                >
                                  Admin Override ({formatPesoDisplay(aiTotalConflict.aiComparableTotal)})
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setAiConflictDismissed(true)}
                                className="rounded px-2 py-1 text-[11px] font-medium text-amber-800 hover:bg-amber-100"
                              >
                                Keep Computed (AI Misread)
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Arithmetic Mismatch Alert */}
                    {mathCheck && (
                      <div
                        role="status"
                        className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-900"
                      >
                        <div className="flex items-center gap-2">
                          <Calculator className="h-4 w-4 shrink-0 text-red-700" />
                          <span>
                            {mathCheck.positiveArrearExcluded ? (
                              <>
                                Current Due (excluding positive arrears) equals{' '}
                              </>
                            ) : (
                              <>Arrear + Current Due equals{' '}</>
                            )}
                            <strong className="font-mono tabular-nums">
                              {formatPesoDisplay(String(mathCheck.expected))}
                            </strong>
                            , which differs from Total Due (
                            <span className="font-mono tabular-nums">
                              {formatPesoDisplay(form.totalDue)}
                            </span>
                            ).{' '}
                            {mathCheck.positiveArrearExcluded
                              ? 'Positive arrears belong to a separate prior-month SOA.'
                              : 'Verify against the scanned bill.'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => updateField('totalDue', mathCheck.expected.toFixed(2))}
                          className="rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-medium text-red-800 hover:bg-red-100 whitespace-nowrap"
                        >
                          Set Total to {formatPesoDisplay(String(mathCheck.expected))}
                        </button>
                      </div>
                    )}

                    {/* Form Validation Error */}
                    {formError && (
                      <div
                        role="alert"
                        className="mb-4 rounded-md border border-red-200 bg-red-50 px-4 py-2.5 text-xs font-medium text-red-800"
                      >
                        {formError}
                      </div>
                    )}

                    {/* For_Process Context Metadata Line */}
                    {selection.mode === 'for_process' && (
                      <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3 text-xs text-slate-600">
                        <div>
                          <span className="font-mono text-slate-900">
                            {selection.item.compositeAccount}
                          </span>
                          {selection.item.unreadableFields.length > 0 && (
                            <span className="ml-2 text-amber-700">
                              · {selection.item.unreadableFields.length} unreadable field
                              {selection.item.unreadableFields.length > 1 ? 's' : ''} left blank
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] text-slate-400">
                          Grace Period, Arrear &amp; Amount Before Due are optional
                        </span>
                      </div>
                    )}

                    {/* SOA Form Fields (Grouped into 3 Scannable Sections) */}
                    <div className="space-y-5">
                      <div>
                        <h3 className="mb-3 border-b border-slate-100 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Statement &amp; Account
                        </h3>
                        <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">
                      {/* SOA ID */}
                      <div>
                        <label
                          htmlFor="soa-id"
                          className="block text-xs font-medium text-slate-700"
                        >
                          SOA ID <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="soa-id"
                          type="text"
                          value={form.soaId}
                          onChange={(e) => updateField('soaId', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      {/* Transaction Type */}
                      <div>
                        <label
                          htmlFor="soa-type"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Transaction Type <span className="text-red-600">*</span>
                        </label>
                        <select
                          id="soa-type"
                          value={form.type}
                          onChange={(e) => updateField('type', e.target.value)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        >
                          {transactionTypeOptions.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* Year */}
                      <div>
                        <label
                          htmlFor="soa-year"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Year <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="soa-year"
                          type="number"
                          min={2020}
                          max={2099}
                          value={form.year}
                          onChange={(e) => updateField('year', e.target.value)}
                          className={`mt-1 w-full rounded-md border bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            unreadableFieldSet.has('Year') && !form.year
                              ? 'border-amber-400 bg-amber-50/40'
                              : 'border-slate-300'
                          }`}
                        />
                        {unreadableFieldSet.has('Year') && !form.year && (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            Left blank — Bill Year was UNREADABLE
                          </p>
                        )}
                      </div>

                      {/* Month */}
                      <div>
                        <label
                          htmlFor="soa-month"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Month <span className="text-red-600">*</span>
                        </label>
                        <select
                          id="soa-month"
                          value={form.month}
                          onChange={(e) => updateField('month', e.target.value)}
                          className={`mt-1 w-full rounded-md border bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            unreadableFieldSet.has('Month') && !form.month
                              ? 'border-amber-400 bg-amber-50/40'
                              : 'border-slate-300'
                          }`}
                        >
                          {!form.month && <option value="">Select month...</option>}
                          {SOA_MONTH_OPTIONS.map((m) => (
                            <option key={m} value={m}>
                              {m}
                            </option>
                          ))}
                        </select>
                        {unreadableFieldSet.has('Month') && !form.month && (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            Left blank — Bill Month was UNREADABLE
                          </p>
                        )}
                      </div>

                      {/* Account No */}
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="soa-account"
                            className="block text-xs font-medium text-slate-700"
                          >
                            Account No <span className="text-red-600">*</span>
                          </label>
                          <button
                            type="button"
                            disabled={!form.accountNo.trim() || !snapshot}
                            onClick={() =>
                              setLedgerTarget({
                                accountNo: form.accountNo.trim(),
                                developer: form.developer.trim(),
                                biller: form.payee.trim(),
                                year: form.year.trim() || undefined,
                                highlightMonth: form.month.trim() || undefined,
                              })
                            }
                            title="Open Account Ledger (Printable View)"
                            className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-40"
                          >
                            <BookOpen className="h-3 w-3" />
                            Ledger
                          </button>
                        </div>
                        <input
                          id="soa-account"
                          type="text"
                          list="ubpp-account-lookup-list"
                          value={form.accountNo}
                          onChange={(e) => updateField('accountNo', e.target.value)}
                          placeholder="e.g. 416771840101"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        <datalist id="ubpp-account-lookup-list">
                          {(snapshot?.accountLookups || []).map((acc, idx) => (
                            <option
                              key={`${acc.accntId || idx}-${acc.accountNo}`}
                              value={acc.accountNo}
                            >
                              {acc.developer ? `${acc.developer} · ` : ''}
                              {acc.payee || acc.site}
                            </option>
                          ))}
                        </datalist>
                        <label
                          htmlFor="soa-is-one-off"
                          className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 cursor-pointer select-none"
                          title="Flag this bill as a one-off or unregistered utility account (no LUT_Accnts master row required)"
                        >
                          <input
                            id="soa-is-one-off"
                            type="checkbox"
                            checked={Boolean(form.isOneOff)}
                            onChange={(e) => updateField('isOneOff', e.target.checked)}
                            className="h-3.5 w-3.5 rounded border-slate-300 text-amber-600 focus:ring-amber-600"
                          />
                          <span>One-Off / Unregistered Account</span>
                          {form.isOneOff && (
                            <span className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                              One-Off
                            </span>
                          )}
                        </label>
                      </div>

                      {/* Developer */}
                      <div>
                        <label
                          htmlFor="soa-developer"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Developer <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="soa-developer"
                          type="text"
                          value={form.developer}
                          onChange={(e) => updateField('developer', e.target.value)}
                          placeholder="e.g. CDC, TNADC"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      {/* Payee + Recommended Pay Method (LUT_Dropdown H:I) */}
                      <div className="sm:col-span-2">
                        <div className="flex items-center justify-between gap-2">
                          <label
                            htmlFor="soa-payee"
                            className="block text-xs font-medium text-slate-700"
                          >
                            Payee <span className="text-red-600">*</span>
                          </label>
                          {liveRecommendedPayMethod ? (
                            <span
                              className={`text-[11px] font-medium whitespace-nowrap ${
                                isOnlinePayMethod(liveRecommendedPayMethod)
                                  ? 'text-emerald-700'
                                  : 'text-slate-600'
                              }`}
                            >
                              Recommended Pay Method: {liveRecommendedPayMethod}
                            </span>
                          ) : form.payee.trim() ? (
                            <span className="text-[11px] text-slate-400 whitespace-nowrap">
                              No LUT_Dropdown H:I match
                            </span>
                          ) : null}
                        </div>
                        <input
                          id="soa-payee"
                          type="text"
                          list="ubpp-payee-lookup-list"
                          value={form.payee}
                          onChange={(e) => updateField('payee', e.target.value)}
                          placeholder="e.g. Meralco, Bocaue Water District"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        <datalist id="ubpp-payee-lookup-list">
                          {payeeSuggestions.map((payeeName) => (
                            <option key={payeeName} value={payeeName} />
                          ))}
                        </datalist>
                      </div>

                      {/* Site (Optional) */}
                      <div>
                        <label
                          htmlFor="soa-site"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Site{' '}
                          <span className="font-normal text-slate-400">(Optional)</span>
                        </label>
                        <input
                          id="soa-site"
                          type="text"
                          value={form.site}
                          onChange={(e) => updateField('site', e.target.value)}
                          placeholder="e.g. B4, SJC"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      {/* Date Submitted (Optional) */}
                      <div>
                        <label
                          htmlFor="soa-date-submitted"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Date Submitted{' '}
                          <span className="font-normal text-slate-400">(Optional)</span>
                        </label>
                        <NumericDateInput
                          id="soa-date-submitted"
                          value={form.dateSubmitted}
                          onChange={(val) => updateField('dateSubmitted', val)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      {/* Link (Drive / Scanned Bill URL) */}
                      <div className="sm:col-span-2">
                        <label
                          htmlFor="soa-link"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Scanned Bill / Drive Link{' '}
                          <span className="font-normal text-slate-400">(Optional)</span>
                        </label>
                        <input
                          id="soa-link"
                          type="url"
                          value={form.link}
                          onChange={(e) => updateField('link', e.target.value)}
                          placeholder="https://drive.google.com/file/d/... or folder URL"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>
                        </div>
                      </div>

                      <div>
                        <h3 className="mb-3 border-b border-slate-100 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                          Billing Cycle &amp; Dates
                        </h3>
                        <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">

                      {/* Cycle From */}
                      <div>
                        <label
                          htmlFor="soa-from"
                          className="block text-xs font-medium text-slate-700"
                        >
                          From <span className="text-red-600">*</span>
                        </label>
                        <NumericDateInput
                          id="soa-from"
                          value={form.from}
                          onChange={(val) => updateField('from', val)}
                          className={`mt-1 w-full rounded-md border bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            unreadableFieldSet.has('From') && !form.from
                              ? 'border-amber-400 bg-amber-50/40'
                              : 'border-slate-300'
                          }`}
                        />
                        {unreadableFieldSet.has('From') && !form.from && (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            Left blank — AI read was UNREADABLE
                          </p>
                        )}
                      </div>

                      {/* Cycle To */}
                      <div>
                        <label
                          htmlFor="soa-to"
                          className="block text-xs font-medium text-slate-700"
                        >
                          To <span className="text-red-600">*</span>
                        </label>
                        <NumericDateInput
                          id="soa-to"
                          value={form.to}
                          onChange={(val) => updateField('to', val)}
                          className={`mt-1 w-full rounded-md border bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            unreadableFieldSet.has('To') && !form.to
                              ? 'border-amber-400 bg-amber-50/40'
                              : 'border-slate-300'
                          }`}
                        />
                        {unreadableFieldSet.has('To') && !form.to && (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            Left blank — AI read was UNREADABLE
                          </p>
                        )}
                      </div>

                      {/* Due Date */}
                      <div>
                        <label
                          htmlFor="soa-due"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Due Date <span className="text-red-600">*</span>
                        </label>
                        <NumericDateInput
                          id="soa-due"
                          value={form.dueDate}
                          onChange={(val) => updateField('dueDate', val)}
                          className={`mt-1 w-full rounded-md border bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            unreadableFieldSet.has('Due Date') && !form.dueDate
                              ? 'border-amber-400 bg-amber-50/40'
                              : 'border-slate-300'
                          }`}
                        />
                        {unreadableFieldSet.has('Due Date') && !form.dueDate && (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            Left blank — AI read was UNREADABLE
                          </p>
                        )}
                      </div>

                      {/* Grace Period (Optional) */}
                      <div>
                        <label
                          htmlFor="soa-grace"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Grace Period{' '}
                          <span className="font-normal text-slate-400">(Optional)</span>
                        </label>
                        <NumericDateInput
                          id="soa-grace"
                          value={form.gracePeriod}
                          onChange={(val) => updateField('gracePeriod', val)}
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                      </div>

                      {/* Consumption */}
                      <div>
                        <label
                          htmlFor="soa-consumption"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Consumption
                        </label>
                        <input
                          id="soa-consumption"
                          type="text"
                          value={form.consumption}
                          onChange={(e) => updateField('consumption', e.target.value)}
                          placeholder="e.g. 28 kWh or 9 cu.m"
                          className={`mt-1 w-full rounded-md border bg-white px-3 py-1.5 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            unreadableFieldSet.has('Consumption') && !form.consumption
                              ? 'border-amber-400 bg-amber-50/40'
                              : 'border-slate-300'
                          }`}
                        />
                        {unreadableFieldSet.has('Consumption') && !form.consumption && (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            Left blank — AI read was UNREADABLE
                          </p>
                        )}
                      </div>
                        </div>
                      </div>

                      <div>
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-1.5">
                          <h3 className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                            Amounts for {form.month || 'Current Month'} {form.year || ''} (₱)
                          </h3>
                          {selection.mode !== 'encoded_soa' && (
                            <button
                              type="button"
                              onClick={() => {
                                if (!showPriorMonthSection && priorMonthDrafts.length === 0) {
                                  handleAddPriorMonthDraft(
                                    ocrDetectedPositiveArrear > 0
                                      ? ocrDetectedPositiveArrear.toFixed(2)
                                      : ''
                                  );
                                } else {
                                  setShowPriorMonthSection((v) => !v);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1 text-[11px] font-semibold text-amber-900 shadow-2xs hover:bg-amber-100"
                            >
                              {showPriorMonthSection || priorMonthDrafts.length > 0
                                ? 'Arrears Panel Open'
                                : '+ Add Arrears / Prior Month'}
                            </button>
                          )}
                        </div>

                        {(ocrDetectedPositiveArrear > 0 || showPriorMonthSection || priorMonthDrafts.length > 0) &&
                          selection.mode !== 'encoded_soa' && (
                            <div
                              className={`mb-3 rounded-lg border px-3 py-2.5 text-xs ${
                                priorMonthInspection.recommendation === 'late_payment_cutoff' &&
                                priorMonthDrafts.length === 0
                                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-950'
                                  : priorMonthInspection.recommendation === 'prior_encoded_unpaid' &&
                                    priorMonthDrafts.length === 0
                                  ? 'border-blue-200 bg-blue-50/70 text-blue-950'
                                  : 'border-amber-300 bg-amber-50/80 text-amber-950'
                              }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0 flex-1">
                                  <div className="font-semibold">
                                    {ocrDetectedPositiveArrear > 0
                                      ? `Bill PDF shows Prior Unpaid Arrear: ${formatPesoDisplay(ocrDetectedPositiveArrear)} (excluded from ${form.month || 'this month'})`
                                      : 'Unpaid Prior Month(s) — Enter on the Month They Belong To'}
                                  </div>
                                  {priorMonthInspection.summary && (
                                    <p className="mt-0.5 text-[11px] opacity-90">
                                      {priorMonthInspection.summary}
                                    </p>
                                  )}
                                  {priorMonthInspection.priorMonths.length > 0 && (
                                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                                      {priorMonthInspection.priorMonths.map((pm) => (
                                        <span
                                          key={`${pm.year}-${pm.month}`}
                                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] font-medium ${
                                            pm.state === 'paid_or_inflight'
                                              ? 'border-emerald-300 bg-white/80 text-emerald-800'
                                              : pm.state === 'unpaid_soa'
                                              ? 'border-blue-300 bg-white/80 text-blue-800'
                                              : 'border-amber-300 bg-white/80 text-amber-900'
                                          }`}
                                        >
                                          {pm.month.slice(0, 3)} {pm.year}: {pm.statusLabel}
                                          {pm.amount ? ` (${formatPesoDisplay(pm.amount)})` : ''}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                </div>
                                {priorMonthDrafts.length === 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      handleAddPriorMonthDraft(
                                        ocrDetectedPositiveArrear > 0
                                          ? ocrDetectedPositiveArrear.toFixed(2)
                                          : ''
                                      )
                                    }
                                    className="shrink-0 rounded-md bg-amber-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-amber-800"
                                  >
                                    + Encode Missing Prior Month
                                  </button>
                                )}
                              </div>

                              {priorMonthDrafts.length > 0 && (
                                <div className="mt-2.5 space-y-2 border-t border-amber-200/80 pt-2">
                                  <div className="flex items-center justify-between text-[11px] font-semibold text-amber-900">
                                    <span>Prior Month SOA(s) to Auto-Encode Alongside {form.month} {form.year}:</span>
                                    <button
                                      type="button"
                                      onClick={() => handleAddPriorMonthDraft('')}
                                      className="text-amber-800 hover:underline"
                                    >
                                      + Split Another Month
                                    </button>
                                  </div>
                                  {priorMonthDrafts.map((draft, idx) => (
                                    <div
                                      key={draft.id}
                                      className="space-y-2 rounded-md border border-amber-200 bg-white/80 p-2.5"
                                    >
                                      <div className="flex items-center justify-between text-[10.5px] font-semibold text-amber-900">
                                        <span>Prior Month SOA #{idx + 1} (inherits Account, Payee, Site, Developer &amp; Link)</span>
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setPriorMonthDrafts((list) =>
                                              list.filter((d) => d.id !== draft.id)
                                            )
                                          }
                                          className="rounded px-1.5 py-0.5 text-rose-600 hover:bg-rose-50 hover:text-rose-800"
                                          title="Remove prior month row"
                                        >
                                          Remove ×
                                        </button>
                                      </div>
                                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                        <div>
                                          <label className="block text-[10px] font-medium text-slate-600">
                                            Month *
                                          </label>
                                          <select
                                            value={draft.month}
                                            onChange={(e) =>
                                              setPriorMonthDrafts((list) =>
                                                list.map((d) =>
                                                  d.id === draft.id ? { ...d, month: e.target.value } : d
                                                )
                                              )
                                            }
                                            className="mt-0.5 w-full rounded border border-amber-300 bg-white px-2 py-1 text-xs text-slate-900"
                                          >
                                            {SOA_MONTH_OPTIONS.map((m) => (
                                              <option key={m} value={m}>
                                                {m}
                                              </option>
                                            ))}
                                          </select>
                                        </div>
                                        <div>
                                          <label className="block text-[10px] font-medium text-slate-600">
                                            Year *
                                          </label>
                                          <input
                                            type="text"
                                            value={draft.year}
                                            onChange={(e) =>
                                              setPriorMonthDrafts((list) =>
                                                list.map((d) =>
                                                  d.id === draft.id ? { ...d, year: e.target.value } : d
                                                )
                                              )
                                            }
                                            placeholder="YYYY"
                                            className="mt-0.5 w-full rounded border border-amber-300 bg-white px-2 py-1 font-mono text-xs text-slate-900"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[10px] font-medium text-slate-600">
                                            Amount (₱) *
                                          </label>
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            value={draft.amount}
                                            onChange={(e) =>
                                              setPriorMonthDrafts((list) =>
                                                list.map((d) =>
                                                  d.id === draft.id ? { ...d, amount: e.target.value } : d
                                                )
                                              )
                                            }
                                            placeholder="0.00"
                                            className="mt-0.5 w-full rounded border border-amber-300 bg-white px-2 py-1 text-right font-mono text-xs font-semibold text-slate-900"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[10px] font-medium text-slate-600">
                                            Consumption
                                          </label>
                                          <input
                                            type="text"
                                            inputMode="decimal"
                                            value={draft.consumption}
                                            onChange={(e) =>
                                              setPriorMonthDrafts((list) =>
                                                list.map((d) =>
                                                  d.id === draft.id ? { ...d, consumption: e.target.value } : d
                                                )
                                              )
                                            }
                                            placeholder="Optional"
                                            className="mt-0.5 w-full rounded border border-amber-300 bg-white px-2 py-1 text-right font-mono text-xs text-slate-900"
                                          />
                                        </div>
                                      </div>
                                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                                        <div>
                                          <label className="block text-[10px] font-medium text-slate-600">
                                            Cycle From
                                          </label>
                                          <NumericDateInput
                                            value={draft.from}
                                            onChange={(val) =>
                                              setPriorMonthDrafts((list) =>
                                                list.map((d) =>
                                                  d.id === draft.id ? { ...d, from: val } : d
                                                )
                                              )
                                            }
                                            placeholder="MM-DD-YYYY"
                                            className="mt-0.5 w-full rounded border border-amber-300 bg-white px-2 py-1 font-mono text-xs text-slate-900"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[10px] font-medium text-slate-600">
                                            Cycle To
                                          </label>
                                          <NumericDateInput
                                            value={draft.to}
                                            onChange={(val) =>
                                              setPriorMonthDrafts((list) =>
                                                list.map((d) =>
                                                  d.id === draft.id ? { ...d, to: val } : d
                                                )
                                              )
                                            }
                                            placeholder="MM-DD-YYYY"
                                            className="mt-0.5 w-full rounded border border-amber-300 bg-white px-2 py-1 font-mono text-xs text-slate-900"
                                          />
                                        </div>
                                        <div>
                                          <label className="block text-[10px] font-medium text-slate-600">
                                            Due Date
                                          </label>
                                          <NumericDateInput
                                            value={draft.dueDate}
                                            onChange={(val) =>
                                              setPriorMonthDrafts((list) =>
                                                list.map((d) =>
                                                  d.id === draft.id ? { ...d, dueDate: val } : d
                                                )
                                              )
                                            }
                                            placeholder="MM-DD-YYYY"
                                            className="mt-0.5 w-full rounded border border-amber-300 bg-white px-2 py-1 font-mono text-xs text-slate-900"
                                          />
                                        </div>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}

                        {accountAdvanceSummary &&
                          accountAdvanceSummary.currentAdvanceBalance > 0 &&
                          !isCancelledSoaType(form.type) &&
                          liveTreatmentInfo.treatment !== 'advance_deposit' && (
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs text-blue-900">
                              <div className="min-w-0">
                                <span className="font-semibold">
                                  Available Advance / Credit Balance:{' '}
                                </span>
                                <span className="font-mono font-semibold tabular-nums">
                                  {formatPesoDisplay(
                                    accountAdvanceSummary.currentAdvanceBalance
                                  )}
                                </span>
                                <span className="ml-1.5 text-[11px] text-blue-700">
                                  (Deposits {formatPesoDisplay(accountAdvanceSummary.totalAdvanceDeposited)} · Applied {formatPesoDisplay(accountAdvanceSummary.totalAdvanceApplied)})
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  const credit = accountAdvanceSummary.currentAdvanceBalance;
                                  const current = parseMoneyNumber(form.currentDue) ?? 0;
                                  const netTotal = Number((current - credit).toFixed(2));
                                  setAdvanceCreditInput(credit.toFixed(2));
                                  setForm((prev) => ({
                                    ...prev,
                                    arrear: (-credit).toFixed(2),
                                    totalDue: netTotal.toFixed(2),
                                  }));
                                  setFormError(null);
                                }}
                                className="rounded border border-blue-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-800 hover:bg-blue-100 whitespace-nowrap"
                              >
                                Apply {formatPesoDisplay(accountAdvanceSummary.currentAdvanceBalance)} Credit
                              </button>
                            </div>
                          )}

                        <div className="grid grid-cols-1 gap-x-4 gap-y-3.5 sm:grid-cols-2">

                      {/* Current Month Charges */}
                      <div>
                        <label
                          htmlFor="soa-current"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Current Month Charges (₱) <span className="text-red-600">*</span>
                        </label>
                        <input
                          id="soa-current"
                          type="text"
                          inputMode="decimal"
                          value={form.currentDue}
                          onChange={(e) => updateField('currentDue', e.target.value)}
                          placeholder="0.00"
                          className={`mt-1 w-full rounded-md border bg-white px-3 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            unreadableFieldSet.has('Current Due') && !form.currentDue
                              ? 'border-amber-400 bg-amber-50/40'
                              : 'border-slate-300'
                          }`}
                        />
                        {unreadableFieldSet.has('Current Due') && !form.currentDue && (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            Left blank — AI read was UNREADABLE
                          </p>
                        )}
                        {!form.currentDue &&
                          selection.mode === 'for_process' &&
                          (() => {
                            const rawAiTot = parseMoneyNumber(selection.item.rawTotalAmount);
                            if (rawAiTot === null) return null;
                            const sug =
                              ocrDetectedPositiveArrear > 0.005 &&
                              rawAiTot > ocrDetectedPositiveArrear + 0.005
                                ? Number((rawAiTot - ocrDetectedPositiveArrear).toFixed(2))
                                : rawAiTot;
                            return (
                              <button
                                type="button"
                                onClick={() => updateField('currentDue', sug.toFixed(2))}
                                className="mt-1 text-[11px] font-semibold text-blue-700 hover:underline"
                              >
                                Use AI Total ({formatPesoDisplay(sug)})
                              </button>
                            );
                          })()}
                      </div>

                      {/* Less: Advance / Overpayment Credit (Math.abs safeguard: + or - input always subtracts) */}
                      <div>
                        <label
                          htmlFor="soa-arrear"
                          className="block text-xs font-medium text-slate-700"
                        >
                          Less: Advance / Credit (₱){' '}
                          <span className="font-normal text-slate-400">(Optional)</span>
                        </label>
                        <input
                          id="soa-arrear"
                          type="text"
                          inputMode="decimal"
                          value={advanceCreditInput}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setAdvanceCreditInput(raw);
                            const n = parseMoneyNumber(raw);
                            if (n !== null && Math.abs(n) > 0.005) {
                              updateField('arrear', (-Math.abs(n)).toFixed(2));
                            } else {
                              updateField('arrear', '');
                            }
                          }}
                          onBlur={() => {
                            const n = parseMoneyNumber(advanceCreditInput);
                            if (n !== null && Math.abs(n) > 0.005) {
                              setAdvanceCreditInput(Math.abs(n).toFixed(2));
                            } else {
                              setAdvanceCreditInput('');
                            }
                          }}
                          placeholder="0.00 (always subtracted)"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        <p className="mt-0.5 text-[10.5px] text-slate-500">
                          Enter credit amount to deduct (e.g. 2000).
                        </p>
                      </div>

                      {/* On/Before Due Discount (Optional — auto-calculates Amount Before Due) */}
                      <div>
                        <label
                          htmlFor="soa-early-discount"
                          className="block text-xs font-medium text-slate-700"
                        >
                          On/Before Due Discount (₱){' '}
                          <span className="font-normal text-slate-400">(Optional)</span>
                        </label>
                        <input
                          id="soa-early-discount"
                          type="text"
                          inputMode="decimal"
                          value={earlyDiscountInput}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setEarlyDiscountInput(raw);
                            const disc = Math.abs(parseMoneyNumber(raw) ?? 0);
                            const pen = Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0);
                            const base = computeEffectiveSoaTotal(form.arrear, form.currentDue).expectedTotal;
                            if (base !== null) {
                              setForm((prev) => ({
                                ...prev,
                                amountBeforeDue:
                                  disc > 0.005 || (pen > 0.005 && !applyPastDuePenaltyNow)
                                    ? Math.max(0, base - disc).toFixed(2)
                                    : '',
                                ...(!adminOverrideUnlocked
                                  ? {
                                      totalDue: (
                                        pen > 0.005 && !applyPastDuePenaltyNow ? base + pen : base
                                      ).toFixed(2),
                                    }
                                  : {}),
                              }));
                              setFormError(null);
                            } else {
                              updateField('amountBeforeDue', '');
                            }
                          }}
                          onBlur={() => {
                            const disc = Math.abs(parseMoneyNumber(earlyDiscountInput) ?? 0);
                            setEarlyDiscountInput(disc > 0.005 ? disc.toFixed(2) : '');
                          }}
                          placeholder="0.00 (prompt-pay discount)"
                          className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                        />
                        {form.amountBeforeDue && (parseMoneyNumber(form.amountBeforeDue) ?? 0) > 0.005 && (
                          <p className="mt-0.5 text-[10.5px] font-semibold text-emerald-700">
                            Pay on/before due: {formatPesoDisplay(form.amountBeforeDue)}
                          </p>
                        )}
                      </div>

                      {/* Past-Due Penalty (Only creates separate Penalties SOA when paid after due / already past due) */}
                      {selection.mode !== 'encoded_soa' ? (
                        <div>
                          <label
                            htmlFor="soa-past-due-penalty"
                            className="block text-xs font-medium text-slate-700"
                          >
                            Past-Due Penalty (₱){' '}
                            <span className="font-normal text-slate-400">(After due only)</span>
                          </label>
                          <input
                            id="soa-past-due-penalty"
                            type="text"
                            inputMode="decimal"
                            value={pastDuePenaltyInput}
                            onChange={(e) => {
                              const raw = e.target.value;
                              setPastDuePenaltyInput(raw);
                              const p = Math.abs(parseMoneyNumber(raw) ?? 0);
                              const nextApplyNow = p > 0.005 ? isBillPastDueToday : false;
                              setApplyPastDuePenaltyNow(nextApplyNow);
                              if (!adminOverrideUnlocked) {
                                const base = computeEffectiveSoaTotal(form.arrear, form.currentDue).expectedTotal;
                                const disc = Math.abs(parseMoneyNumber(earlyDiscountInput) ?? 0);
                                if (base !== null) {
                                  if (p > 0.005 && !nextApplyNow) {
                                    setForm((prev) => ({
                                      ...prev,
                                      amountBeforeDue: Math.max(0, base - disc).toFixed(2),
                                      totalDue: (base + p).toFixed(2),
                                    }));
                                  } else {
                                    setForm((prev) => ({
                                      ...prev,
                                      amountBeforeDue: disc > 0.005 ? Math.max(0, base - disc).toFixed(2) : '',
                                      totalDue: base.toFixed(2),
                                    }));
                                  }
                                }
                              }
                            }}
                            onBlur={() => {
                              const p = Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0);
                              setPastDuePenaltyInput(p > 0.005 ? p.toFixed(2) : '');
                            }}
                            placeholder="0.00 (only if paid after due)"
                            className="mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-1.5 text-right font-mono text-xs text-slate-900 tabular-nums placeholder:font-sans placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
                          />
                          {Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0) > 0.005 && (
                            <label className="mt-1 flex items-start gap-1.5 text-[10.5px] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={applyPastDuePenaltyNow}
                                onChange={(e) => {
                                  const checked = e.target.checked;
                                  setApplyPastDuePenaltyNow(checked);
                                  if (!adminOverrideUnlocked) {
                                    const p = Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0);
                                    const base = computeEffectiveSoaTotal(form.arrear, form.currentDue).expectedTotal;
                                    const disc = Math.abs(parseMoneyNumber(earlyDiscountInput) ?? 0);
                                    if (base !== null) {
                                      if (p > 0.005 && !checked) {
                                        setForm((prev) => ({
                                          ...prev,
                                          amountBeforeDue: Math.max(0, base - disc).toFixed(2),
                                          totalDue: (base + p).toFixed(2),
                                        }));
                                      } else {
                                        setForm((prev) => ({
                                          ...prev,
                                          amountBeforeDue: disc > 0.005 ? Math.max(0, base - disc).toFixed(2) : '',
                                          totalDue: base.toFixed(2),
                                        }));
                                      }
                                    }
                                  }
                                }}
                                className="mt-0.5 rounded border-amber-400"
                              />
                              <span
                                className={
                                  applyPastDuePenaltyNow
                                    ? 'font-semibold text-amber-800'
                                    : 'text-slate-600'
                                }
                              >
                                {applyPastDuePenaltyNow
                                  ? `Past due — creates separate “Penalties” SOA (${formatPesoDisplay(Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0))})`
                                  : `Stored in Before/After Due (${formatPesoDisplay(form.amountBeforeDue || form.currentDue)} on time → ${formatPesoDisplay(form.totalDue)} late) · Check if already past due`}
                              </span>
                            </label>
                          )}
                        </div>
                      ) : (
                        <div />
                      )}

                      {/* Total Due (Auto-calculated by default; unlocked via Admin Override) */}
                      <div className="sm:col-span-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor="soa-total"
                            className="flex items-center gap-1.5 text-xs font-medium text-slate-700"
                          >
                            <span>
                              Total Due (₱) <span className="text-red-600">*</span>
                            </span>
                            {!adminOverrideUnlocked && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                                Auto-calculated
                              </span>
                            )}
                          </label>
                          <div className="flex items-center gap-2.5">
                            {canOverrideTotal && (
                              <button
                                type="button"
                                onClick={() => {
                                  const nextUnlocked = !adminOverrideUnlocked;
                                  setAdminOverrideUnlocked(nextUnlocked);
                                  if (!nextUnlocked) {
                                    // Re-sync Total Due to the computed formula when turning Admin Override OFF
                                    const base = computeEffectiveSoaTotal(
                                      form.arrear,
                                      form.currentDue
                                    ).expectedTotal;
                                    const disc = Math.abs(parseMoneyNumber(earlyDiscountInput) ?? 0);
                                    const pen = Math.abs(parseMoneyNumber(pastDuePenaltyInput) ?? 0);
                                    if (base !== null) {
                                      setForm((prev) => ({
                                        ...prev,
                                        amountBeforeDue:
                                          disc > 0.005 || (pen > 0.005 && !applyPastDuePenaltyNow)
                                            ? Math.max(0, base - disc).toFixed(2)
                                            : '',
                                        totalDue: (
                                          pen > 0.005 && !applyPastDuePenaltyNow ? base + pen : base
                                        ).toFixed(2),
                                      }));
                                    }
                                  }
                                }}
                                className={`rounded border px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                  adminOverrideUnlocked
                                    ? 'border-amber-400 bg-amber-100 text-amber-900'
                                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                {adminOverrideUnlocked ? 'Admin Override: ON' : 'Admin Override'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setAdvanceCreditInput('');
                                setEarlyDiscountInput('');
                                setPastDuePenaltyInput('');
                                setForm((prev) => ({
                                  ...prev,
                                  arrear: '',
                                  currentDue: '0.00',
                                  amountBeforeDue: '',
                                  totalDue: '0.00',
                                }));
                                setFormError(null);
                              }}
                              className="text-[11px] font-medium text-slate-600 hover:text-slate-900 hover:underline"
                            >
                              Set as ₱0 Bill
                            </button>
                          </div>
                        </div>
                        <input
                          id="soa-total"
                          type="text"
                          inputMode="decimal"
                          readOnly={!adminOverrideUnlocked}
                          value={form.totalDue}
                          onChange={(e) => {
                            if (!adminOverrideUnlocked) return;
                            updateField('totalDue', e.target.value);
                          }}
                          placeholder="0.00"
                          className={`mt-1 w-full rounded-md border px-3 py-2 text-right font-mono text-sm font-semibold tabular-nums placeholder:font-normal placeholder:text-slate-400 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700 ${
                            !adminOverrideUnlocked
                              ? 'border-slate-200 bg-slate-50 text-slate-800 cursor-default'
                              : unreadableFieldSet.has('Total Due') && !form.totalDue
                              ? 'border-amber-400 bg-amber-50/40 text-slate-900'
                              : 'border-amber-400 bg-white text-slate-900'
                          }`}
                        />
                        {unreadableFieldSet.has('Total Due') && !form.totalDue && (
                          <p className="mt-0.5 text-[11px] text-amber-700">
                            Left blank — AI read was UNREADABLE
                          </p>
                        )}
                        {!isCancelledSoaType(form.type) &&
                          liveBeforeAfterInfo.amountBeforeDue !== null && (
                            <div
                              className={`mt-2 rounded-md border px-3 py-2 text-[11px] leading-relaxed ${
                                liveBeforeAfterInfo.hasPositiveDiff
                                  ? liveBeforeAfterInfo.isPastDue
                                    ? 'border-amber-200 bg-amber-50/80 text-amber-900'
                                    : 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                                  : liveBeforeAfterInfo.difference < -0.005
                                  ? 'border-red-200 bg-red-50/80 text-red-900'
                                  : 'border-slate-200 bg-slate-50 text-slate-700'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold">
                                  {liveBeforeAfterInfo.hasAnyDiff ? (
                                    <>
                                      Before vs. After Due Diff:{' '}
                                      <span className="font-mono tabular-nums">
                                        {liveBeforeAfterInfo.difference >= 0 ? '+' : ''}
                                        {formatPesoDisplay(liveBeforeAfterInfo.difference)}
                                      </span>
                                      {liveBeforeAfterInfo.percentDiff !== null && (
                                        <span className="ml-1 font-mono text-[10px] opacity-80">
                                          ({liveBeforeAfterInfo.percentDiff >= 0 ? '+' : ''}
                                          {liveBeforeAfterInfo.percentDiff.toFixed(1)}%)
                                        </span>
                                      )}
                                    </>
                                  ) : (
                                    'Amount Before Due matches Total Due (₱0.00 difference)'
                                  )}
                                </span>
                                <div className="inline-flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const before = parseMoneyNumber(form.amountBeforeDue);
                                      if (before !== null) {
                                        const base = computeEffectiveSoaTotal(
                                          form.arrear,
                                          form.currentDue
                                        ).expectedTotal;
                                        const afterTenPct = Number((before * 1.1).toFixed(2));
                                        const refBase = base ?? before;
                                        const pen = Math.max(
                                          0,
                                          Number((afterTenPct - refBase).toFixed(2))
                                        );
                                        setPastDuePenaltyInput(pen > 0.005 ? pen.toFixed(2) : '');
                                        setApplyPastDuePenaltyNow(false);
                                        setForm((prev) => ({
                                          ...prev,
                                          totalDue: afterTenPct.toFixed(2),
                                        }));
                                        setFormError(null);
                                      }
                                    }}
                                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-700 hover:bg-slate-100"
                                  >
                                    Set After Due (+10%)
                                  </button>
                                  {liveBeforeAfterInfo.difference < -0.005 && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const before = parseMoneyNumber(form.amountBeforeDue);
                                        const base = computeEffectiveSoaTotal(
                                          form.arrear,
                                          form.currentDue
                                        ).expectedTotal;
                                        setPastDuePenaltyInput('');
                                        setApplyPastDuePenaltyNow(false);
                                        if (before !== null) {
                                          setForm((prev) => ({
                                            ...prev,
                                            totalDue: (
                                              adminOverrideUnlocked ? before : base ?? before
                                            ).toFixed(2),
                                          }));
                                          setFormError(null);
                                        }
                                      }}
                                      className="rounded border border-red-300 bg-white px-2 py-0.5 text-[10px] font-medium text-red-700 hover:bg-red-50"
                                    >
                                      Match Before Due
                                    </button>
                                  )}
                                </div>
                              </div>
                              {liveBeforeAfterInfo.hasPositiveDiff && (
                                <p className="mt-0.5 opacity-90">
                                  {liveBeforeAfterInfo.isPastDue
                                    ? `Past Due (${liveBeforeAfterInfo.dueDateIso || 'no due date'}) — Online Pay & RFP auto-apply After Due (${formatPesoDisplay(liveBeforeAfterInfo.recommendedAmount ?? '')}).`
                                    : `On/Before Due (${liveBeforeAfterInfo.dueDateIso || 'no due date'}) — Online Pay & RFP auto-apply Before Due (${formatPesoDisplay(liveBeforeAfterInfo.recommendedAmount ?? '')}), saving ${formatPesoDisplay(liveBeforeAfterInfo.difference)}.`}
                                </p>
                              )}
                            </div>
                          )}
                        {!isCancelledSoaType(form.type) &&
                          liveTreatmentInfo.treatment !== 'standard' && (
                            <div
                              className={`mt-2 rounded-md border px-3 py-2 text-[11px] leading-relaxed ${
                                liveTreatmentInfo.treatment === 'advance_deposit' ||
                                liveTreatmentInfo.treatment === 'full_advance'
                                  ? 'border-emerald-200 bg-emerald-50/80 text-emerald-900'
                                  : liveTreatmentInfo.treatment === 'overpayment_credit' ||
                                    liveTreatmentInfo.treatment === 'partial_advance'
                                  ? 'border-blue-200 bg-blue-50/80 text-blue-900'
                                  : 'border-slate-200 bg-slate-50 text-slate-700'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="font-semibold">
                                  Billing Treatment: {liveTreatmentInfo.label}
                                </span>
                                <span className="font-mono text-[10px] font-semibold uppercase tracking-wide">
                                  {liveTreatmentInfo.requiresDisbursement
                                    ? 'Proceeds to Online / RFP'
                                    : 'Auto-Closes at SOA (Skips Online / RFP)'}
                                </span>
                              </div>
                              <p className="mt-0.5 opacity-90">{liveTreatmentSummary}</p>
                            </div>
                          )}
                      </div>
                        </div>
                      </div>
                    </div>

                    {/* Auto-release notice when account has prior Deferred (Next Cycle) Online SOAs */}
                    {selection.mode !== 'encoded_soa' && priorDeferredSoasForForm.length > 0 && (
                      <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50/70 px-3.5 py-2.5 text-xs text-blue-950">
                        <div className="font-semibold">
                          Prior Deferred Online SOA Detected ({priorDeferredSoasForForm.length})
                        </div>
                        <p className="mt-0.5 text-[11px] text-blue-900">
                          {priorDeferredSoasForForm
                            .map(
                              (s) =>
                                `${s.month} ${s.year} (${formatPesoDisplay(s.totalDue)})`
                            )
                            .join(', ')}{' '}
                          is currently <strong>Deferred (Next Cycle)</strong>. Saving this bill will
                          automatically release it back to <strong>Online Pay</strong> for
                          single-fee multi-month consolidation.
                        </p>
                      </div>
                    )}

                    {/* Optional Bill Intake checkbox to defer low-value Online bills to next cycle */}
                    {canEdit &&
                      selection.mode !== 'encoded_soa' &&
                      isFormOnlineRecommended &&
                      liveTreatmentInfo.requiresDisbursement && (
                        <label className="mt-3 flex cursor-pointer items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50/50 px-3.5 py-2.5 text-xs text-amber-950">
                          <input
                            type="checkbox"
                            checked={deferNewBillToNextCycle}
                            onChange={(e) => setDeferNewBillToNextCycle(e.target.checked)}
                            className="mt-0.5 h-3.5 w-3.5 rounded border-amber-400 text-amber-700"
                          />
                          <span>
                            <strong className="font-semibold">
                              Defer to Next Cycle (Online Consolidation Hold)
                            </strong>
                            <span className="block text-[11px] text-amber-800">
                              Hold this small-amount Online bill out of Online Pay &amp; Online
                              Payment Desk until next cycle&apos;s bill is filed or est.{' '}
                              <span className="font-mono font-semibold">
                                {estimateNextCycleDeferDate(form.to, form.dueDate)}
                              </span>
                              .
                            </span>
                          </span>
                        </label>
                      )}

                    {/* Read-only For_Process workflow note */}
                    {selection.mode === 'for_process' && (
                      <p className="mt-5 border-t border-slate-100 pt-3.5 text-[11px] leading-relaxed text-slate-500">
                        <span className="font-mono text-slate-700">For_Process</span> is generated
                        by formula (<span className="font-mono">A1</span>) and is never edited or
                        deleted here. Once transferred to <span className="font-mono">SOA</span>,
                        the submission web app clears its pending status automatically.
                      </p>
                    )}
                      </div>

                      {/* Sticky Bottom Action Bar */}
                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3 shrink-0">
                        <div className="flex flex-wrap items-center gap-2.5 text-xs">
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            Total {formatPesoDisplay(form.totalDue)}
                          </span>
                          <span className="text-slate-300" aria-hidden="true">·</span>
                          {liveDuplicateMatches.length > 0 ? (
                            <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                              <AlertTriangle className="h-3.5 w-3.5" />
                              Duplicate ({liveDuplicateMatches.length})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              Clear
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2.5 shrink-0">
                          <span className="hidden font-mono text-[11px] text-slate-400 sm:inline">
                            Ctrl+Enter
                          </span>
                          {canEdit && selection.mode === 'for_process' && (
                            <button
                              type="button"
                              onClick={handleSubmitTransferOrManual}
                              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                            >
                              {liveDuplicateMatches.length > 0
                                ? 'Transfer Override'
                                : 'Save Bill & Open Next'}
                              <ArrowRight className="h-3.5 w-3.5" />
                            </button>
                          )}
                          {canEdit && selection.mode === 'manual' && (
                            <button
                              type="button"
                              onClick={handleSubmitTransferOrManual}
                              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                            >
                              <Save className="h-3.5 w-3.5" />
                              Add to SOA
                            </button>
                          )}
                          {canEdit && selection.mode === 'encoded_soa' && (
                            <button
                              type="button"
                              onClick={handleSaveSoaUpdate}
                              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap"
                            >
                              <Save className="h-3.5 w-3.5" />
                              Save Update
                            </button>
                          )}
                          {!canEdit && (
                            <span className="rounded bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-500">
                              View Only
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })()}

                {/* RIGHT HALF OF MAIN PANE: LINKED SCANNED BILL VIEWER */}
                {rightLayout !== 'form' && (
                  <div
                    className={`min-h-0 ${
                      rightLayout === 'split'
                        ? 'border-t border-slate-200 xl:border-t-0 xl:border-l'
                        : ''
                    }`}
                  >
                    <ScannedBillViewer
                      link={form.link}
                      title={viewerTitle}
                      subtitle={viewerSubtitle}
                    />
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>

      <AccountLedgerPopupModal
        key={ledgerTarget ? `ledger-${ledgerTarget.accountNo}-${ledgerTarget.year || ''}` : 'ledger-none'}
        target={ledgerTarget}
        snapshot={snapshot}
        onClose={() => setLedgerTarget(null)}
      />

      <ToastBanner message={statusNotice} onDismiss={() => setStatusNotice(null)} />
    </main>
  );
}
