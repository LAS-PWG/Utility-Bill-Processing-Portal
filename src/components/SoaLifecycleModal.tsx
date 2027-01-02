import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  CreditCard,
  ExternalLink,
  FileText,
  History,
  Landmark,
  Loader2,
  Receipt,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  CvOrRecord,
  OnlinePaymentRecord,
  OnlineReplenishmentRecord,
  RfpRecord,
  SoaRecord,
} from '../types/billing';
import { AuditLogEntry } from '../types/audit';
import {
  formatPesoDisplay,
  isConsolidatedOnlinePaymentStatus,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseConsolidatedTargetPeriod,
  parseCoveredPeriodsList,
  sanitizeExternalUrl,
} from '../services/billingService';
import { computeAuditRowDiff, fetchChangeLogs } from '../services/auditLogService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { formatDisplayDate } from '../utils/billingUi';

interface SoaLifecycleModalProps {
  soa: SoaRecord | null;
  snapshot: BillingWorkspaceSnapshot | null;
  dbConfig: DatabaseConfig;
  onClose: () => void;
}

function formatAuditTimestamp(iso: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function describeWhereItIsNow(params: {
  soa: SoaRecord;
  activeOnline: OnlinePaymentRecord | null;
  activeRfps: RfpRecord[];
  matchedOrs: CvOrRecord[];
  matchedReplenishment: OnlineReplenishmentRecord | null;
}): {
  headline: string;
  location: string;
  nextStep: string;
  tone: 'emerald' | 'blue' | 'amber' | 'rose' | 'slate';
} {
  const { soa, activeOnline, activeRfps, matchedOrs, matchedReplenishment } = params;

  if (soa.isCancelled) {
    return {
      headline: 'Cancelled',
      location: `SOA Sheet (Row #${soa.rowIndex}) · Type = Cancel`,
      nextStep: 'Excluded from all payment queues, RFP creation, and duplicate checks.',
      tone: 'rose',
    };
  }
  if (soa.isLoss) {
    return {
      headline: 'Tagged as Loss',
      location: `Online Pay → Losses (${soa.lossSourceFund || 'Online Fund'})`,
      nextStep: soa.lossReason
        ? `Excluded from RFP reimbursement. Reason: ${soa.lossReason} (${
            soa.lossDate ? formatDisplayDate(soa.lossDate) : 'Logged'
          }${soa.lossBy ? ` · by ${soa.lossBy}` : ''}). Reversible in Online Pay → Losses.`
        : 'Excluded from RFP reimbursement. Reversible in Online Pay → Losses.',
      tone: 'rose',
    };
  }
  if (
    activeOnline &&
    (activeOnline.status || '').toLowerCase().includes('partially paid')
  ) {
    return {
      headline: 'Partially Paid Online',
      location: 'Online Payment Desk → 1. To Pay Online (Partial Tranche)',
      nextStep: `Paid so far: ${formatPesoDisplay(activeOnline.actualAmountPaid || '0')} of ${formatPesoDisplay(
        activeOnline.totalDue || soa.totalDue
      )}. Remaining balance stays in To Pay until the final tranche settles the bill.`,
      tone: 'amber',
    };
  }
  if (soa.isContested) {
    return {
      headline: 'Contested (On Hold)',
      location: 'Online Pay & Create RFP → Contested Tab',
      nextStep: soa.contestReason
        ? `Held out of payment queues until resolved. Reason: ${soa.contestReason}`
        : 'Held out of payment queues until resolved.',
      tone: 'rose',
    };
  }
  if (soa.isDeferredActive && activeRfps.length === 0) {
    return {
      headline: 'Deferred (Next Cycle)',
      location: 'Online Pay & Create RFP → Deferred Tab',
      nextStep: `Held for Online consolidation until ${
        soa.deferUntilDate ? formatDisplayDate(soa.deferUntilDate) : 'next cycle'
      } or when the next bill is filed in Bill Intake (whichever comes first).`,
      tone: 'amber',
    };
  }
  if (!soa.requiresDisbursement) {
    return {
      headline: soa.lifecycleStatus,
      location: `SOA Sheet (Row #${soa.rowIndex}) · Auto-Closed`,
      nextStep: 'No disbursement required (Zero Bill / Advance / Credit Carryover).',
      tone: 'slate',
    };
  }

  const primaryRfp = activeRfps[0] || null;
  if (primaryRfp) {
    const rfpLabel = primaryRfp.rfpNo || `RFP Row #${primaryRfp.rowIndex}`;
    if (primaryRfp.isOnlineLiquidation) {
      if (primaryRfp.cvNumber) {
        return {
          headline: 'Paid & Liquidated',
          location: `RFP Directory · RFP ${rfpLabel} · CV ${primaryRfp.cvNumber}`,
          nextStep: matchedReplenishment?.dateReplenished
            ? `Fund replenished on ${formatDisplayDate(matchedReplenishment.dateReplenished)}. Cycle complete.`
            : 'CV recorded and liquidation completed.',
          tone: 'emerald',
        };
      }
      if (matchedReplenishment?.dateReplenished) {
        return {
          headline: 'Replenished (Awaiting CV)',
          location: `RFP Directory → CV & Releases · RFP ${rfpLabel}`,
          nextStep: `Fund replenished on ${formatDisplayDate(matchedReplenishment.dateReplenished)}; awaiting Accounting CV encoding.`,
          tone: 'blue',
        };
      }
      return {
        headline: 'RFP Processing (Online Liquidation)',
        location: `RFP Directory → CV & Releases & Online Desk → Tab 3 (Fund Liquidation)`,
        nextStep: `Included in Liquidation RFP ${rfpLabel} (${primaryRfp.rfpDate ? formatDisplayDate(primaryRfp.rfpDate) : 'date pending'}). Awaiting replenishment & CV.`,
        tone: 'blue',
      };
    }

    // Regular Cheque RFP
    if (matchedOrs.length > 0 || (primaryRfp.cvNumber && primaryRfp.paymentDate)) {
      return {
        headline: 'Paid (Cheque Disbursed & OR Recorded)',
        location: `RFP Directory → Receipts (OR) · RFP ${rfpLabel}`,
        nextStep:
          matchedOrs.length > 0
            ? `${matchedOrs.length} Official Receipt(s) recorded in CV_OR. Cycle complete.`
            : `Cheque payment recorded on ${formatDisplayDate(primaryRfp.paymentDate)}.`,
        tone: 'emerald',
      };
    }
    if (primaryRfp.cvNumber) {
      return {
        headline: 'Cheque Released (Awaiting OR)',
        location: `RFP Directory → Receipts (OR) · RFP ${rfpLabel} · CV ${primaryRfp.cvNumber}`,
        nextStep: `Cheque/CV released${primaryRfp.cvDate ? ` on ${formatDisplayDate(primaryRfp.cvDate)}` : ''}. Awaiting Official Receipt (OR) encoding.`,
        tone: 'blue',
      };
    }
    return {
      headline: 'RFP Processing (Awaiting CV)',
      location: `RFP Directory → CV & Releases · RFP ${rfpLabel}`,
      nextStep: `RFP ${rfpLabel} created${primaryRfp.rfpDate ? ` on ${formatDisplayDate(primaryRfp.rfpDate)}` : ''}. Awaiting CV & Cheque release.`,
      tone: 'blue',
    };
  }

  if (activeOnline) {
    if (isConsolidatedOnlinePaymentStatus(activeOnline.status)) {
      return {
        headline: 'Paid Online (Consolidated into Latest Month)',
        location: `Online Pay · ${activeOnline.status}`,
        nextStep: `Paid online${activeOnline.paymentDate ? ` on ${formatDisplayDate(activeOnline.paymentDate)}` : ''}${activeOnline.sourceFund ? ` via ${activeOnline.sourceFund}` : ''} together with the latest stacked month. Awaiting Liquidation RFP on the latest month.`,
        tone: 'amber',
      };
    }
    if (isOnlinePaymentRecordPaid(activeOnline)) {
      return {
        headline: 'Paid Online (Awaiting Liquidation RFP)',
        location: 'Online Desk → Tab 2 (For RFP) & Create RFP → Online Liquidation',
        nextStep: `Paid online${activeOnline.paymentDate ? ` on ${formatDisplayDate(activeOnline.paymentDate)}` : ''}${activeOnline.sourceFund ? ` via ${activeOnline.sourceFund}` : ''}. Ready to batch into an Online Liquidation RFP.`,
        tone: 'amber',
      };
    }
    return {
      headline: 'Queued Online (To Pay)',
      location: 'Online Payment Desk → Tab 1 (To Pay Online)',
      nextStep: `Queued in Online_Payment (Row #${activeOnline.rowIndex}). Awaiting PIC online payment.`,
      tone: 'blue',
    };
  }

  if (soa.isDeferredMatured) {
    return {
      headline: 'Matured from Hold (Ready for Online Pay)',
      location: 'Online Pay → Online Queue',
      nextStep: `Hold matured on ${soa.deferUntilDate ? formatDisplayDate(soa.deferUntilDate) : 'schedule'}. Ready to queue for Online Payment.`,
      tone: 'emerald',
    };
  }

  return {
    headline: 'Encoded in SOA (No RFP Yet)',
    location:
      (soa.recommendedPayType || '').toLowerCase().includes('online')
        ? 'Online Pay → Un-RFP’d SOAs Queue'
        : 'Create RFP → From SOA (Cheque)',
    nextStep: `Awaiting queueing into ${
      (soa.recommendedPayType || '').toLowerCase().includes('online')
        ? 'Online Payment'
        : 'a Cheque RFP'
    }.`,
    tone: 'slate',
  };
}

export function SoaLifecycleModal({
  soa,
  snapshot,
  dbConfig,
  onClose,
}: SoaLifecycleModalProps) {
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [logsError, setLogsError] = useState<string | null>(null);

  const traceData = useMemo(() => {
    if (!soa || !snapshot) return null;
    const soaIdLow = (soa.soaId || '').trim().toLowerCase();
    const accNorm = normalizeAccountKey(soa.accountNo);
    const soaYear = normalizeYearValue(soa.year);
    const soaMonth = normalizeMonthName(soa.month).toLowerCase();

    const equivAccs = new Set<string>([accNorm]);
    const mapped = snapshot.accountEquivalenceMap?.get(accNorm);
    if (mapped) {
      for (const k of mapped) equivAccs.add(k);
    }

    const matchesSoaIdentity = (
      refId: string | undefined,
      accNo: string | undefined,
      yr: string | undefined,
      mo: string | undefined
    ): boolean => {
      if (soaIdLow && refId && refId.trim().toLowerCase() === soaIdLow) return true;
      const nAcc = normalizeAccountKey(accNo || '');
      if (!nAcc || !equivAccs.has(nAcc)) return false;
      return (
        normalizeYearValue(yr || '') === soaYear &&
        normalizeMonthName(mo || '').toLowerCase() === soaMonth
      );
    };

    const matchedOnlineRows = (snapshot.onlinePaymentRows || []).filter((op) =>
      matchesSoaIdentity(op.soaId, op.accountNo, op.year, op.month)
    );
    const activeOnline =
      matchedOnlineRows.find((op) => !isMovedToChequeStatus(op.status)) ||
      matchedOnlineRows[0] ||
      null;

    // Also resolve consolidated parent Online_Payment row if this SOA was stacked into a newer month
    let consolidatedParentOp: OnlinePaymentRecord | null = null;
    if (activeOnline && isConsolidatedOnlinePaymentStatus(activeOnline.status)) {
      const target = parseConsolidatedTargetPeriod(activeOnline.status);
      if (target) {
        consolidatedParentOp =
          (snapshot.onlinePaymentRows || []).find(
            (op) =>
              op.rowIndex !== activeOnline.rowIndex &&
              !isMovedToChequeStatus(op.status) &&
              !isConsolidatedOnlinePaymentStatus(op.status) &&
              equivAccs.has(normalizeAccountKey(op.accountNo)) &&
              normalizeYearValue(op.year) === target.year &&
              normalizeMonthName(op.month).toLowerCase() === target.month.toLowerCase()
          ) || null;
      }
    }
    if (!consolidatedParentOp && soaYear && soaMonth) {
      consolidatedParentOp =
        (snapshot.onlinePaymentRows || []).find((op) => {
          if (isMovedToChequeStatus(op.status) || isConsolidatedOnlinePaymentStatus(op.status)) {
            return false;
          }
          if (!equivAccs.has(normalizeAccountKey(op.accountNo))) return false;
          if (!op.cells?.CoveredPeriods) return false;
          return parseCoveredPeriodsList(op.cells.CoveredPeriods).some(
            (p) => p.year === soaYear && p.month.toLowerCase() === soaMonth
          );
        }) || null;
    }

    const matchedRfps = (snapshot.rfpAll || [])
      .filter((r) => {
        if (matchesSoaIdentity(r.requestId, r.accountNo, r.year, r.month)) return true;
        if (!consolidatedParentOp) return false;
        const pIdLow = (consolidatedParentOp.soaId || '').trim().toLowerCase();
        if (pIdLow && (r.requestId || '').trim().toLowerCase() === pIdLow) return true;
        return (
          equivAccs.has(normalizeAccountKey(r.accountNo)) &&
          normalizeYearValue(r.year) === normalizeYearValue(consolidatedParentOp.year) &&
          normalizeMonthName(r.month).toLowerCase() ===
            normalizeMonthName(consolidatedParentOp.month).toLowerCase()
        );
      })
      .sort((a, b) => {
        if (a.isCancelled !== b.isCancelled) return a.isCancelled ? 1 : -1;
        return a.rowIndex - b.rowIndex;
      });
    const activeRfps = matchedRfps.filter((r) => !r.isCancelled);
    const cancelledRfps = matchedRfps.filter((r) => r.isCancelled);

    // Also include legacy 2026 cancelled RFPs from Migrated_Bills_2026 for this account+period (deduped against live cancelled RFPs)
    const liveCancelledRfpNos = new Set(
      cancelledRfps.map((r) => (r.rfpNo || '').trim().toLowerCase()).filter(Boolean)
    );
    const cancelledMigratedRfps = (snapshot.migratedAll || []).filter((m) => {
      if (!m.isCancelled) return false;
      const rfpClean = (m.rfpNo || '').trim();
      if (!rfpClean || rfpClean === '-' || rfpClean.toLowerCase() === 'n/a') return false;
      if (liveCancelledRfpNos.has(rfpClean.toLowerCase())) return false;
      if (matchesSoaIdentity(m.referenceId, m.accountNo, m.year, m.month)) return true;
      if (!consolidatedParentOp) return false;
      return (
        equivAccs.has(normalizeAccountKey(m.accountNo)) &&
        normalizeYearValue(m.year) === normalizeYearValue(consolidatedParentOp.year) &&
        normalizeMonthName(m.month).toLowerCase() ===
          normalizeMonthName(consolidatedParentOp.month).toLowerCase()
      );
    });

    const rfpNosLower = new Set(
      activeRfps.map((r) => (r.rfpNo || '').trim().toLowerCase()).filter(Boolean)
    );
    const matchedOrs = (snapshot.cvOrAll || []).filter((cv) =>
      rfpNosLower.has((cv.rfpNo || '').trim().toLowerCase())
    );

    const matchedReplenishment =
      (snapshot.onlineReplenishmentRows || []).find((rep) =>
        rfpNosLower.has((rep.rfpNo || '').trim().toLowerCase())
      ) || null;

    const whereNow = describeWhereItIsNow({
      soa,
      activeOnline: activeOnline || consolidatedParentOp,
      activeRfps,
      matchedOrs,
      matchedReplenishment,
    });

    return {
      matchedOnlineRows,
      activeOnline,
      activeRfps,
      cancelledRfps,
      cancelledMigratedRfps,
      matchedOrs,
      matchedReplenishment,
      whereNow,
    };
  }, [soa, snapshot]);

  const loadAuditTrail = useCallback(async () => {
    if (!soa || dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) return;
    setIsLoadingLogs(true);
    setLogsError(null);
    try {
      const res = await fetchChangeLogs(dbConfig, {
        days: 14,
        limit: 400,
      });
      const soaIdLow = (soa.soaId || '').trim().toLowerCase();
      const accLow = (soa.accountNo || '').trim().toLowerCase();
      const rfpNos = new Set(
        [
          ...(traceData?.activeRfps || []),
          ...(traceData?.cancelledRfps || []),
        ]
          .map((r) => (r.rfpNo || '').trim().toLowerCase())
          .filter(Boolean)
      );

      const matching = (res.entries || []).filter((e) => {
        const hay = `${e.recordKey || ''} ${e.summary || ''} ${e.beforeJson || ''} ${e.afterJson || ''}`.toLowerCase();
        if (soaIdLow && hay.includes(soaIdLow)) return true;
        for (const rfpNo of rfpNos) {
          if (rfpNo && hay.includes(rfpNo)) return true;
        }
        if (
          accLow &&
          e.sheetName === 'SOA' &&
          e.targetRowIndex === soa.rowIndex &&
          hay.includes(accLow)
        ) {
          return true;
        }
        return false;
      });
      setAuditLogs(matching);
    } catch (err) {
      setLogsError(err instanceof Error ? err.message : 'Unable to load Audit_Change_Log entries.');
    } finally {
      setIsLoadingLogs(false);
    }
  }, [soa, dbConfig, traceData?.activeRfps, traceData?.cancelledRfps]);

  useEffect(() => {
    if (soa) {
      void loadAuditTrail();
    } else {
      setAuditLogs([]);
      setLogsError(null);
    }
  }, [soa, loadAuditTrail]);

  if (!soa || !traceData) return null;

  const safeLink = sanitizeExternalUrl(soa.link);
  const toneClasses: Record<'emerald' | 'blue' | 'amber' | 'rose' | 'slate', string> = {
    emerald: 'border-emerald-300 bg-emerald-50/70 text-emerald-950',
    blue: 'border-blue-300 bg-blue-50/70 text-blue-950',
    amber: 'border-amber-300 bg-amber-50/70 text-amber-950',
    rose: 'border-rose-300 bg-rose-50/70 text-rose-950',
    slate: 'border-slate-300 bg-slate-50 text-slate-900',
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="SOA Lifecycle and Audit Trail"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
        {/* Modal Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <History className="h-5 w-5 shrink-0 text-blue-700" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-slate-900">
                  SOA Lifecycle &amp; Audit Trail
                </h3>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                  {soa.soaId || `Row #${soa.rowIndex}`}
                </span>
                {safeLink && (
                  <a
                    href={safeLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-700 hover:underline"
                  >
                    Bill Scan
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
              <p className="mt-0.5 truncate text-xs text-slate-500">
                <span className="font-mono font-semibold text-slate-700">{soa.accountNo}</span> ·{' '}
                {soa.month} {soa.year} · {soa.payee || '—'} · {soa.developer || '—'} ·{' '}
                <span className="font-mono font-semibold text-slate-800">
                  {formatPesoDisplay(soa.totalDue)}
                </span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close lifecycle modal"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5 text-xs">
          {/* WHERE IT IS NOW */}
          <div className={`rounded-xl border p-4 ${toneClasses[traceData.whereNow.tone]}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[10px] font-bold uppercase tracking-wider opacity-75">
                Current Stage · Where It Is Now
              </span>
              <span className="rounded-full border border-current/25 bg-white/60 px-2.5 py-0.5 text-[11px] font-bold">
                {traceData.whereNow.headline}
              </span>
            </div>
            <div className="mt-1.5 text-xs font-semibold">{traceData.whereNow.location}</div>
            <p className="mt-1 text-[11.5px] opacity-90">{traceData.whereNow.nextStep}</p>
          </div>

          {/* LIFECYCLE STEPS TIMELINE */}
          <div>
            <h4 className="mb-2.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Operational Lifecycle Steps
            </h4>
            <ol className="relative space-y-3 border-l-2 border-slate-200 pl-5">
              {/* STEP 1: SOA ENCODED */}
              <li className="relative">
                <span className="absolute -left-[27px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border border-blue-300 bg-blue-50 text-blue-700">
                  <FileText className="h-3 w-3" />
                </span>
                <div className="rounded-lg border border-slate-200 bg-white p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      1. Bill Intake / SOA Registered
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      SOA Row #{soa.rowIndex} · {soa.dateCreated ? formatDisplayDate(soa.dateCreated) : soa.dateSubmitted ? formatDisplayDate(soa.dateSubmitted) : '—'}
                    </span>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-3">
                    <div>
                      <span className="text-slate-500">Type:</span>{' '}
                      <strong className="text-slate-800">{soa.type || 'Bills'}</strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Cycle:</span>{' '}
                      <span className="font-mono text-slate-800">
                        {soa.from ? formatDisplayDate(soa.from) : '—'} –{' '}
                        {soa.to ? formatDisplayDate(soa.to) : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Due Date:</span>{' '}
                      <span className="font-mono text-slate-800">
                        {soa.dueDate ? formatDisplayDate(soa.dueDate) : '—'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Current Due:</span>{' '}
                      <span className="font-mono text-slate-800">
                        {formatPesoDisplay(soa.currentDue)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Arrear:</span>{' '}
                      <span className="font-mono text-slate-800">
                        {soa.arrear ? formatPesoDisplay(soa.arrear) : '₱0.00'}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500">Total Due:</span>{' '}
                      <strong className="font-mono text-slate-900">
                        {formatPesoDisplay(soa.totalDue)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-slate-500">Suggested Pay:</span>{' '}
                      <span className="text-slate-800">{soa.recommendedPayType || 'Cheque'}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Consumption:</span>{' '}
                      <span className="font-mono text-slate-800">{soa.consumption || '—'}</span>
                    </div>
                    {soa.isOneOff && (
                      <div>
                        <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                          One-Off Account
                        </span>
                      </div>
                    )}
                  </div>
                </div>
              </li>

              {/* STEP 2: HOLD / CONTEST EVENTS (IF ANY) */}
              {(soa.isDeferred || soa.isContested) && (
                <li className="relative">
                  <span
                    className={`absolute -left-[27px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border ${
                      soa.isContested
                        ? 'border-rose-300 bg-rose-50 text-rose-700'
                        : 'border-amber-300 bg-amber-50 text-amber-700'
                    }`}
                  >
                    {soa.isContested ? (
                      <ShieldAlert className="h-3 w-3" />
                    ) : (
                      <CalendarClock className="h-3 w-3" />
                    )}
                  </span>
                  <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-3">
                    {soa.isDeferred && (
                      <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-amber-950">
                            Hold · Deferred (Next Cycle)
                            {soa.isDeferredMatured ? ' — Matured' : ' — Active'}
                          </span>
                          <span className="font-mono text-[11px] text-amber-800">
                            Maturity:{' '}
                            {soa.deferUntilDate ? formatDisplayDate(soa.deferUntilDate) : 'Next Bill'}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-amber-900">
                          {soa.deferReason || 'Held for next-cycle Online consolidation'}
                          {soa.deferredBy ? ` · Held by ${soa.deferredBy}` : ''}
                          {soa.deferredDate ? ` on ${formatDisplayDate(soa.deferredDate)}` : ''}
                        </p>
                      </div>
                    )}
                    {soa.isContested && (
                      <div className={soa.isDeferred ? 'mt-2 border-t border-amber-200 pt-2' : ''}>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-rose-900">Contested Hold</span>
                          <span className="font-mono text-[11px] text-rose-700">
                            {soa.contestedDate ? formatDisplayDate(soa.contestedDate) : '—'}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-rose-800">
                          {soa.contestReason || 'Under contest'}
                          {soa.contestedBy ? ` · Marked by ${soa.contestedBy}` : ''}
                        </p>
                      </div>
                    )}
                  </div>
                </li>
              )}

              {/* STEP 3: ONLINE PAYMENT LANE (IF ANY) */}
              {traceData.matchedOnlineRows.map((op) => {
                const paid = isOnlinePaymentRecordPaid(op);
                const moved = isMovedToChequeStatus(op.status);
                return (
                  <li key={`op-${op.rowIndex}`} className="relative">
                    <span
                      className={`absolute -left-[27px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border ${
                        paid
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                          : 'border-blue-300 bg-blue-50 text-blue-700'
                      }`}
                    >
                      <CreditCard className="h-3 w-3" />
                    </span>
                    <div className="rounded-lg border border-slate-200 bg-white p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-slate-900">
                          Online Payment {paid ? '· Paid Online' : moved ? '· Switched to Cheque' : '· Queued'}
                        </span>
                        <span className="font-mono text-[11px] text-slate-500">
                          Online_Payment Row #{op.rowIndex} · Status: {op.status || 'Pending'}
                        </span>
                      </div>
                      <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-3">
                        <div>
                          <span className="text-slate-500">Added:</span>{' '}
                          <span className="font-mono text-slate-800">
                            {op.dateAdded ? formatDisplayDate(op.dateAdded) : '—'}
                            {op.addedBy ? ` (${op.addedBy})` : ''}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Paid Date:</span>{' '}
                          <span className="font-mono text-slate-800">
                            {op.paymentDate ? formatDisplayDate(op.paymentDate) : 'Pending'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Actual Paid:</span>{' '}
                          <strong className="font-mono text-slate-900">
                            {op.actualAmountPaid
                              ? formatPesoDisplay(op.actualAmountPaid)
                              : formatPesoDisplay(op.totalDue)}
                          </strong>
                        </div>
                        <div>
                          <span className="text-slate-500">Source Fund:</span>{' '}
                          <span className="text-slate-800">{op.sourceFund || '—'}</span>
                        </div>
                        <div>
                          <span className="text-slate-500">Tx / Transfer Fee:</span>{' '}
                          <span className="font-mono text-slate-800">
                            {op.transactionFee || '0'} / {op.transferFee || '0'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500">Ref / Paid By:</span>{' '}
                          <span className="font-mono text-slate-800">
                            {op.paymentRef || '—'}
                            {op.paidBy ? ` · ${op.paidBy}` : ''}
                          </span>
                        </div>
                      </div>
                    </div>
                  </li>
                );
              })}

              {/* STEP 4: RFP & CV (ACTIVE + HISTORICAL CANCELLED) */}
              {[...traceData.activeRfps, ...traceData.cancelledRfps].map((rfp) => (
                <li key={`rfp-${rfp.rowIndex}`} className="relative">
                  <span
                    className={`absolute -left-[27px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border ${
                      rfp.isCancelled
                        ? 'border-rose-300 bg-rose-50 text-rose-700'
                        : rfp.cvNumber
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                        : 'border-blue-300 bg-blue-50 text-blue-700'
                    }`}
                  >
                    <Landmark className="h-3 w-3" />
                  </span>
                  <div
                    className={`rounded-lg border p-3 ${
                      rfp.isCancelled
                        ? 'border-rose-200 bg-rose-50/40'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        RFP {rfp.rfpNo || `Row #${rfp.rowIndex}`}
                        {rfp.isCancelled && (
                          <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-rose-800">
                            Cancelled / Historical
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        RFP_Request Row #{rfp.rowIndex} · {rfp.payType || 'Cheque'}
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-3">
                      <div>
                        <span className="text-slate-500">RFP Date:</span>{' '}
                        <span className="font-mono text-slate-800">
                          {rfp.rfpDate ? formatDisplayDate(rfp.rfpDate) : '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">RFP Amount:</span>{' '}
                        <strong className="font-mono text-slate-900">
                          {formatPesoDisplay(rfp.rfpAmount)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500">RFP Status:</span>{' '}
                        <span className="text-slate-800">{rfp.rfpStatus || '—'}</span>
                      </div>
                      <div>
                        <span className="text-slate-500">CV Number:</span>{' '}
                        <span className="font-mono font-semibold text-slate-800">
                          {rfp.cvNumber || 'Pending'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">CV Date:</span>{' '}
                        <span className="font-mono text-slate-800">
                          {rfp.cvDate ? formatDisplayDate(rfp.cvDate) : '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Payment Date:</span>{' '}
                        <span className="font-mono text-slate-800">
                          {rfp.paymentDate ? formatDisplayDate(rfp.paymentDate) : '—'}
                        </span>
                      </div>
                    </div>
                    {rfp.isCancelled && rfp.rfpCancel && (
                      <div className="mt-2 rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900">
                        {rfp.rfpCancel}
                      </div>
                    )}
                  </div>
                </li>
              ))}

              {/* STEP 4B: LEGACY 2026 CANCELLED MIGRATED RFPS */}
              {traceData.cancelledMigratedRfps.map((mig) => (
                <li key={`mig-cancelled-rfp-${mig.rowIndex}`} className="relative">
                  <span className="absolute -left-[27px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border border-rose-300 bg-rose-50 text-rose-700">
                    <Landmark className="h-3 w-3" />
                  </span>
                  <div className="rounded-lg border border-rose-200 bg-rose-50/40 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        RFP {mig.rfpNo}
                        <span className="ml-2 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-rose-800">
                          Cancelled · 2026 Migrated
                        </span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        Migrated_Bills_2026 Row #{mig.rowIndex}
                        {mig.legacyRow ? ` (Old Row #${mig.legacyRow})` : ''}
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-3">
                      <div>
                        <span className="text-slate-500">RFP Date:</span>{' '}
                        <span className="font-mono text-slate-800">
                          {mig.rfpDate ? formatDisplayDate(mig.rfpDate) : '—'}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">RFP Amount:</span>{' '}
                        <strong className="font-mono text-slate-900">
                          {formatPesoDisplay(mig.rfpAmount || mig.amount)}
                        </strong>
                      </div>
                      <div>
                        <span className="text-slate-500">Pay Type:</span>{' '}
                        <span className="text-slate-800">{mig.payType || '—'}</span>
                      </div>
                    </div>
                    {(mig.rfpCancel || mig.migrationNotes || mig.status) && (
                      <div className="mt-2 rounded border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] text-rose-900">
                        {mig.rfpCancel || mig.migrationNotes || mig.status}
                      </div>
                    )}
                  </div>
                </li>
              ))}

              {/* STEP 5: OFFICIAL RECEIPTS (CV_OR) & REPLENISHMENT */}
              {traceData.matchedOrs.length > 0 && (
                <li className="relative">
                  <span className="absolute -left-[27px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border border-emerald-300 bg-emerald-50 text-emerald-700">
                    <Receipt className="h-3 w-3" />
                  </span>
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="font-semibold text-slate-900">
                      Official Receipts Recorded ({traceData.matchedOrs.length})
                    </div>
                    <div className="mt-1.5 divide-y divide-slate-100">
                      {traceData.matchedOrs.map((cv) => (
                        <div
                          key={`or-${cv.rowIndex}`}
                          className="flex flex-wrap items-center justify-between gap-2 py-1 text-[11px]"
                        >
                          <span className="font-mono font-semibold text-slate-800">
                            OR {cv.receiptNo || '—'} · {cv.receiptType || 'OR'}
                          </span>
                          <span className="font-mono text-slate-600">
                            {cv.receiptDate ? formatDisplayDate(cv.receiptDate) : '—'} ·{' '}
                            {formatPesoDisplay(cv.amount)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </li>
              )}

              {traceData.matchedReplenishment && (
                <li className="relative">
                  <span className="absolute -left-[27px] top-0.5 flex h-5 w-5 items-center justify-center rounded-full border border-emerald-300 bg-emerald-50 text-emerald-700">
                    <CheckCircle2 className="h-3 w-3" />
                  </span>
                  <div className="rounded-lg border border-slate-200 bg-white p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-slate-900">
                        Online Fund Replenishment ·{' '}
                        {traceData.matchedReplenishment.replenishmentStatus}
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {traceData.matchedReplenishment.dateReplenished
                          ? `Replenished ${formatDisplayDate(traceData.matchedReplenishment.dateReplenished)}`
                          : traceData.matchedReplenishment.expectedDate
                          ? `Expected ${formatDisplayDate(traceData.matchedReplenishment.expectedDate)}`
                          : 'Pending'}
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-600">
                      <span>
                        RFP Total:{' '}
                        <strong className="font-mono text-slate-800">
                          {formatPesoDisplay(traceData.matchedReplenishment.rfpTotalAmount)}
                        </strong>
                      </span>
                      <span>
                        Check: <strong>{traceData.matchedReplenishment.checkStatus}</strong>
                      </span>
                    </div>
                  </div>
                </li>
              )}
            </ol>
          </div>

          {/* LIVE AUDIT_CHANGE_LOG HISTORY (14-DAY ROLLING) */}
          <div className="border-t border-slate-200 pt-4">
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5 text-slate-500" />
                <h4 className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  Recent Audit Log Events (Last 14 Days · {auditLogs.length})
                </h4>
              </div>
              <button
                type="button"
                disabled={isLoadingLogs}
                onClick={() => void loadAuditTrail()}
                className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${isLoadingLogs ? 'animate-spin' : ''}`} />
                Refresh
              </button>
            </div>

            {isLoadingLogs ? (
              <div className="flex items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 py-6 text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                Loading Audit_Change_Log history…
              </div>
            ) : logsError ? (
              <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {logsError}
              </div>
            ) : auditLogs.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 py-5 text-center text-[11px] text-slate-500">
                No Audit_Change_Log mutations recorded for this SOA within the last 14 days.
              </div>
            ) : (
              <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white">
                {auditLogs.map((entry) => {
                  const diffs = computeAuditRowDiff(entry.beforeJson, entry.afterJson).filter(
                    (d) => d.changed
                  );
                  return (
                    <div key={entry.logId} className="px-3.5 py-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase text-slate-700">
                            {entry.actionType}
                          </span>
                          <span className="font-mono text-[11px] font-semibold text-slate-800">
                            {entry.sheetName}
                          </span>
                          <span className="text-[11px] text-slate-600">
                            by <strong>{entry.actorUsername}</strong>
                          </span>
                        </div>
                        <span className="font-mono text-[10.5px] text-slate-500">
                          {formatAuditTimestamp(entry.timestamp)}
                        </span>
                      </div>
                      {entry.summary && (
                        <p className="mt-1 text-[11px] text-slate-700">{entry.summary}</p>
                      )}
                      {diffs.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {diffs.slice(0, 6).map((d) => (
                            <span
                              key={`${entry.logId}-${d.field}`}
                              className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
                            >
                              {d.field}: {d.beforeValue || '∅'} → <strong>{d.afterValue || '∅'}</strong>
                            </span>
                          ))}
                          {diffs.length > 6 && (
                            <span className="text-[10px] text-slate-500">
                              +{diffs.length - 6} more field(s)
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
