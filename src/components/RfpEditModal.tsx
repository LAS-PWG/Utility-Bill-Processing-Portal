import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  History,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import {
  BillingWorkspaceSnapshot,
  CreateRfpLineInput,
  RfpBatchGroup,
  RfpRecord,
} from '../types/billing';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  addSoasToExistingRfp,
  isMovedToChequeStatus,
  isOnlinePaymentRecordPaid,
  matchesAccountAwareQuery,
  normalizeAccountKey,
  parseMoneyNumber,
  parseSheetDateToIso,
  removeSoaFromExistingRfp,
  updateRfpMetadata,
} from '../services/billingService';
import { DatabaseConfig } from '../services/sheetsDatabase';
import { formatDisplayDate } from '../utils/billingUi';
import { submitApprovalRequest } from '../services/approvalService';
import { ApprovalDiffItem } from '../types/approval';
import { NumericDateInput } from './NumericDateInput';

interface RfpEditModalProps {
  group: RfpBatchGroup;
  snapshot: BillingWorkspaceSnapshot;
  dbConfig: DatabaseConfig;
  currentUser: PortalUser;
  canEditData: boolean;
  canAddSoa: boolean;
  canRemoveSoa: boolean;
  canBypassApproval?: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onMutated: (notice: string, patchedSnapshot?: BillingWorkspaceSnapshot) => Promise<void>;
  onClose: () => void;
}

type EditTab = 'details' | 'add_soa' | 'remove_soa';

function formatPeso(n: number): string {
  return `₱${n.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function RfpEditModal({
  group,
  snapshot,
  dbConfig,
  currentUser,
  canEditData,
  canAddSoa,
  canRemoveSoa,
  canBypassApproval = true,
  onRequestConfirm,
  onMutated,
  onClose,
}: RfpEditModalProps) {
  const initialTab: EditTab = canEditData ? 'details' : canAddSoa ? 'add_soa' : 'remove_soa';
  const [activeTab, setActiveTab] = useState<EditTab>(initialTab);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 1. Edit Details state
  const [rfpDate, setRfpDate] = useState(() => parseSheetDateToIso(group.rfpDate) || group.rfpDate);
  const [payType, setPayType] = useState(() => group.payType || (group.isOnlineLiquidation ? 'E-Banking' : 'Cheque'));
  const [expectedEbanking, setExpectedEbanking] = useState(() => group.expectedEbanking || '');
  const [lineAmounts, setLineAmounts] = useState<Record<number, string>>(() => {
    const map: Record<number, string> = {};
    for (const r of group.rows) {
      map[r.rowIndex] = r.rfpAmount || '';
    }
    return map;
  });

  // 2. Add SOA state
  const [addSearch, setAddSearch] = useState('');
  const [selectedAddKeys, setSelectedAddKeys] = useState<Set<string>>(new Set());

  // 3. Remove SOA state
  const [removeReasons, setRemoveReasons] = useState<Record<number, string>>({});

  // Lookup SME Type by normalized Account No from LUT_Accnts
  const smeTypeByNormAcc = useMemo(() => {
    const map = new Map<string, string>();
    for (const acct of snapshot.masterAccounts || []) {
      const sme = (acct.smeType || acct.group || '').trim();
      if (!sme) continue;
      for (const raw of [acct.currentAccountNo, acct.currentAccountNoAlt, ...(acct.linkedAccountNos || [])]) {
        const k = normalizeAccountKey(raw || '');
        if (k && !map.has(k)) map.set(k, sme);
      }
    }
    return map;
  }, [snapshot.masterAccounts]);

  // Removed SOAs History for this RFP (rows stamped `{rfpNo}-REMOVED` or referencing this RFP for the same Developer)
  const removedHistoryRows = useMemo<RfpRecord[]>(() => {
    const rfpClean = group.rfpNo.trim().toLowerCase();
    const devClean = (group.developer || group.rows[0]?.developer || '').trim().toLowerCase();
    const removedTag = `${rfpClean}-removed`;
    return (snapshot.rfpAll || []).filter((r) => {
      if (devClean && (r.developer || '').trim().toLowerCase() !== devClean) return false;
      const rNo = (r.rfpNo || '').trim().toLowerCase();
      const rCancel = (r.rfpCancel || '').toLowerCase();
      return (
        rNo === removedTag ||
        (r.isCancelled && rCancel.includes(`removed from ${rfpClean}`))
      );
    });
  }, [snapshot.rfpAll, group.rfpNo, group.developer, group.rows]);

  // Eligible SOAs / Online Payments to add (strictly same Developer & same Payee!)
  const existingSoaIdSet = useMemo(() => {
    const set = new Set<string>();
    for (const r of snapshot.rfpAll || []) {
      if (!r.isCancelled && r.requestId) set.add(r.requestId.trim().toLowerCase());
    }
    return set;
  }, [snapshot.rfpAll]);

  const targetDev = (group.developer || group.rows[0]?.developer || '').trim().toLowerCase();
  const targetPayee = (group.rows[0]?.biller || group.billerSummary || '').trim().toLowerCase();

  const eligibleToAdd = useMemo<
    Array<{
      key: string;
      line: CreateRfpLineInput;
      smeType: string;
      statusLabel: string;
    }>
  >(() => {
    const q = addSearch.trim().toLowerCase();
    const list: Array<{
      key: string;
      line: CreateRfpLineInput;
      smeType: string;
      statusLabel: string;
    }> = [];

    if (group.isOnlineLiquidation) {
      const soaById = new Map(
        (snapshot.soaAll || []).map((s) => [s.soaId.trim().toLowerCase(), s])
      );
      for (const op of snapshot.onlinePaymentRows || []) {
        if (isMovedToChequeStatus(op.status)) continue;
        const stLow = (op.status || '').toLowerCase();
        if (
          stLow.includes('liquidat') ||
          stLow.includes('rfp created') ||
          stLow.includes('consolidated into') ||
          stLow.includes('cancel')
        ) {
          continue;
        }
        if (op.soaId && existingSoaIdSet.has(op.soaId.trim().toLowerCase())) continue;
        const soa = op.soaId ? soaById.get(op.soaId.trim().toLowerCase()) : undefined;
        const dev = (op.developer || soa?.developer || '').trim();
        const payee = (op.payee || soa?.payee || '').trim();
        if (targetDev && dev.toLowerCase() !== targetDev) continue;
        if (targetPayee && payee.toLowerCase() !== targetPayee) continue;
        const smeType = smeTypeByNormAcc.get(normalizeAccountKey(op.accountNo)) || '';
        const hay = `${op.soaId} ${op.accountNo} ${payee} ${op.month} ${op.year} ${smeType}`;
        if (q && !matchesAccountAwareQuery(hay, op.accountNo, q, snapshot)) continue;

        list.push({
          key: `op-${op.rowIndex}`,
          smeType,
          statusLabel: isOnlinePaymentRecordPaid(op) ? 'Paid Online' : 'Queued Online',
          line: {
            soaId: op.soaId,
            accountNo: op.accountNo,
            year: op.year || soa?.year || '',
            month: op.month || soa?.month || '',
            transactionType: op.type || soa?.type || 'Bills',
            biller: payee,
            site: soa?.site || '',
            developer: dev,
            submitted: soa?.dateSubmitted || '',
            link: op.link || soa?.link || '',
            dateFrom: soa?.from || '',
            dateTo: soa?.to || '',
            dueDate: op.dueDate || soa?.dueDate || '',
            consumption: soa?.consumption || '',
            amount: op.totalDue || soa?.totalDue || '',
            onlinePaymentRowIndex: op.rowIndex,
          },
        });
      }
    } else {
      for (const soa of snapshot.soaWithoutRfp || []) {
        if (soa.isCancelled || soa.hasRfp || soa.isInOnlinePayment || !soa.requiresDisbursement) {
          continue;
        }
        if (targetDev && soa.developer.trim().toLowerCase() !== targetDev) continue;
        if (targetPayee && soa.payee.trim().toLowerCase() !== targetPayee) continue;
        const smeType = smeTypeByNormAcc.get(normalizeAccountKey(soa.accountNo)) || '';
        const hay = `${soa.soaId} ${soa.accountNo} ${soa.payee} ${soa.site} ${soa.month} ${soa.year} ${smeType}`;
        if (q && !matchesAccountAwareQuery(hay, soa.accountNo, q, snapshot)) continue;

        list.push({
          key: `soa-${soa.rowIndex}`,
          smeType,
          statusLabel: soa.type || 'Bills',
          line: {
            soaId: soa.soaId,
            accountNo: soa.accountNo,
            year: soa.year,
            month: soa.month,
            transactionType: soa.type || 'Bills',
            biller: soa.payee,
            site: soa.site,
            developer: soa.developer,
            submitted: soa.dateSubmitted,
            link: soa.link,
            dateFrom: soa.from,
            dateTo: soa.to,
            dueDate: soa.dueDate,
            consumption: soa.consumption,
            amount: soa.totalDue,
          },
        });
      }
    }

    return list;
  }, [
    group.isOnlineLiquidation,
    snapshot.onlinePaymentRows,
    snapshot.soaAll,
    snapshot.soaWithoutRfp,
    existingSoaIdSet,
    targetDev,
    targetPayee,
    smeTypeByNormAcc,
    addSearch,
  ]);

  const handleSaveDetails = () => {
    setError(null);
    if (!canBypassApproval) {
      const diffs: ApprovalDiffItem[] = [];
      const origDate = parseSheetDateToIso(group.rfpDate) || group.rfpDate;
      if ((rfpDate || origDate) !== origDate) {
        diffs.push({ field: 'RFP Date', before: origDate || '—', after: rfpDate || '—' });
      }
      const origPayType = group.payType || (group.isOnlineLiquidation ? 'E-Banking' : 'Cheque');
      if (payType !== origPayType) {
        diffs.push({ field: 'Pay Type', before: origPayType || '—', after: payType || '—' });
      }
      if ((expectedEbanking || '') !== (group.expectedEbanking || '')) {
        diffs.push({
          field: 'Expected E-Banking',
          before: group.expectedEbanking || '—',
          after: expectedEbanking || '—',
        });
      }
      const lineAmountsBySoaId: Record<string, string> = {};
      for (const r of group.rows) {
        const nextAmt = lineAmounts[r.rowIndex] ?? r.rfpAmount ?? '';
        const key = (r.requestId || '').trim().toLowerCase();
        if (key) lineAmountsBySoaId[key] = nextAmt;
        if (String(nextAmt).trim() !== String(r.rfpAmount || '').trim()) {
          diffs.push({
            field: `Amount (${r.accountNo} · ${r.month} ${r.year})`,
            before: r.rfpAmount || '—',
            after: nextAmt || '—',
          });
        }
      }
      if (diffs.length === 0) {
        setError('No changes detected to submit for approval.');
        return;
      }
      onRequestConfirm({
        title: `Submit RFP Edit for Approval (${group.rfpNo})`,
        description: `Your account requires approval before modifying RFP ${group.rfpNo}. This queues ${diffs.length} change(s) in the Approvals tab without modifying the live RFP yet.`,
        details: diffs.slice(0, 6).map((d) => `${d.field}: ${d.before} → ${d.after}`),
        confirmLabel: 'Submit for Approval',
        tone: 'primary',
        onConfirm: async () => {
          setIsBusy(true);
          try {
            const created = await submitApprovalRequest(dbConfig, {
              requestType: 'RFP_EDIT_DATA',
              targetLabel: `RFP ${group.rfpNo} (${group.developer} · ${group.billerSummary})`,
              targetKey: group.rfpNo,
              summary: `Edit ${diffs.length} detail(s) on RFP ${group.rfpNo}`,
              reason: `RFP metadata/amount edit requested for ${group.rfpNo}`,
              diffs,
              payload: {
                type: 'RFP_EDIT_DATA',
                rfpNo: group.rfpNo,
                developer: group.developer,
                groupKey: group.groupKey,
                rfpDate,
                payType,
                expectedEbanking,
                lineAmountsBySoaId,
                lineAmountsByRowIndex: lineAmounts,
              },
              requestedBy: currentUser.username,
              requestedByName: currentUser.fullName || currentUser.username,
            });
            await onMutated(
              `Submitted approval request ${created.approvalId} to edit RFP ${group.rfpNo}.`
            );
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to submit approval request.');
          } finally {
            setIsBusy(false);
          }
        },
      });
      return;
    }

    onRequestConfirm({
      title: `Save Changes to RFP ${group.rfpNo}`,
      description: `Update RFP Date, Pay Type, and line amounts across all ${group.rows.length} active row(s) of RFP ${group.rfpNo}.`,
      details: [
        `RFP No: ${group.rfpNo}`,
        `RFP Date: ${rfpDate || group.rfpDate}`,
        `Pay Type: ${payType}`,
      ],
      confirmLabel: 'Save RFP Changes',
      tone: 'primary',
      onConfirm: async () => {
        setIsBusy(true);
        try {
          const patched = await updateRfpMetadata(
            dbConfig,
            group,
            {
              rfpDate,
              payType,
              expectedEbanking,
              lineAmountsByRowIndex: lineAmounts,
            },
            snapshot,
            currentUser.username
          );
          await onMutated(`Updated RFP ${group.rfpNo} details successfully.`, patched);
          onClose();
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to update RFP details.');
        } finally {
          setIsBusy(false);
        }
      },
    });
  };

  const handleAddSelectedSoas = () => {
    const picked = eligibleToAdd.filter((item) => selectedAddKeys.has(item.key));
    if (picked.length === 0) return;
    setError(null);
    if (!canBypassApproval) {
      const diffs: ApprovalDiffItem[] = picked.map((p) => ({
        field: `Add SOA (${p.line.soaId || p.line.accountNo})`,
        before: 'Without RFP',
        after: `Add to ${group.rfpNo} · ${p.line.accountNo} (${p.line.month} ${p.line.year}) · ${formatPeso(parseMoneyNumber(p.line.amount) ?? 0)}`,
      }));
      onRequestConfirm({
        title: `Submit Add ${picked.length} SOA(s) for Approval (${group.rfpNo})`,
        description: `Your account requires approval before adding SOA(s) to RFP ${group.rfpNo}.`,
        details: diffs.map((d) => d.after),
        confirmLabel: 'Submit for Approval',
        tone: 'primary',
        onConfirm: async () => {
          setIsBusy(true);
          try {
            const created = await submitApprovalRequest(dbConfig, {
              requestType: 'RFP_ADD_SOA',
              targetLabel: `RFP ${group.rfpNo} (${group.developer} · ${group.billerSummary})`,
              targetKey: group.rfpNo,
              summary: `Add ${picked.length} SOA(s) to RFP ${group.rfpNo}`,
              reason: `Add ${picked.length} SOA(s) to existing RFP ${group.rfpNo}`,
              diffs,
              payload: {
                type: 'RFP_ADD_SOA',
                rfpNo: group.rfpNo,
                developer: group.developer,
                groupKey: group.groupKey,
                lines: picked.map((p) => p.line),
              },
              requestedBy: currentUser.username,
              requestedByName: currentUser.fullName || currentUser.username,
            });
            await onMutated(
              `Submitted approval request ${created.approvalId} to add ${picked.length} SOA(s) to RFP ${group.rfpNo}.`
            );
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to submit approval request.');
          } finally {
            setIsBusy(false);
          }
        },
      });
      return;
    }

    onRequestConfirm({
      title: `Add ${picked.length} SOA(s) to RFP ${group.rfpNo}`,
      description: `Append ${picked.length} matching SOA(s) into active RFP ${group.rfpNo} (${group.developer} · ${group.billerSummary}).`,
      details: picked.map(
        (p) => `${p.line.accountNo} (${p.line.month} ${p.line.year}) · ${formatPeso(parseMoneyNumber(p.line.amount) ?? 0)}`
      ),
      confirmLabel: `Add ${picked.length} SOA(s)`,
      tone: 'primary',
      onConfirm: async () => {
        setIsBusy(true);
        try {
          await addSoasToExistingRfp(
            dbConfig,
            group,
            picked.map((p) => p.line),
            snapshot,
            currentUser.username
          );
          await onMutated(`Added ${picked.length} SOA(s) to RFP ${group.rfpNo}.`);
          onClose();
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to add SOA(s) to RFP.');
        } finally {
          setIsBusy(false);
        }
      },
    });
  };

  const handleRemoveRow = (row: RfpRecord) => {
    if (group.rows.length <= 1) {
      setError('Cannot remove the last SOA from an RFP — use Cancel RFP instead.');
      return;
    }
    const reason = (removeReasons[row.rowIndex] || '').trim();
    setError(null);
    if (!canBypassApproval) {
      const diffs: ApprovalDiffItem[] = [
        {
          field: `SOA ${row.requestId || row.accountNo}`,
          before: `Active in ${group.rfpNo} (${row.month} ${row.year} · ${formatPeso(parseMoneyNumber(row.rfpAmount) ?? 0)})`,
          after: `Archive as ${group.rfpNo}-REMOVED & return SOA to Without RFP`,
        },
      ];
      onRequestConfirm({
        title: `Submit Remove SOA for Approval (${group.rfpNo})`,
        description: `Your account requires approval before removing ${row.accountNo} from RFP ${group.rfpNo}.`,
        details: [
          `Account: ${row.accountNo} (${row.month} ${row.year})`,
          `Amount: ${formatPeso(parseMoneyNumber(row.rfpAmount) ?? 0)}`,
          ...(reason ? [`Reason: ${reason}`] : []),
        ],
        confirmLabel: 'Submit for Approval',
        tone: 'danger',
        onConfirm: async () => {
          setIsBusy(true);
          try {
            const created = await submitApprovalRequest(dbConfig, {
              requestType: 'RFP_REMOVE_SOA',
              targetLabel: `RFP ${group.rfpNo} · ${row.accountNo} (${row.month} ${row.year})`,
              targetKey: group.rfpNo,
              summary: `Remove ${row.requestId || row.accountNo} from RFP ${group.rfpNo}`,
              reason: reason || `Remove ${row.accountNo} from RFP ${group.rfpNo}`,
              diffs,
              payload: {
                type: 'RFP_REMOVE_SOA',
                rfpNo: group.rfpNo,
                developer: group.developer,
                groupKey: group.groupKey,
                targetRowIndex: row.rowIndex,
                targetSoaId: row.requestId,
                targetAccountNo: row.accountNo,
                reason,
              },
              requestedBy: currentUser.username,
              requestedByName: currentUser.fullName || currentUser.username,
            });
            await onMutated(
              `Submitted approval request ${created.approvalId} to remove ${row.accountNo} from RFP ${group.rfpNo}.`
            );
            onClose();
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Failed to submit approval request.');
          } finally {
            setIsBusy(false);
          }
        },
      });
      return;
    }

    onRequestConfirm({
      title: `Remove ${row.accountNo} from RFP ${group.rfpNo}`,
      description: `This row will be archived in RFP_Request as "${group.rfpNo}-REMOVED" (Status: Removed from RFP) for full audit history, and the SOA will immediately return to Without RFP.`,
      details: [
        `Account: ${row.accountNo} (${row.month} ${row.year})`,
        `Amount: ${formatPeso(parseMoneyNumber(row.rfpAmount) ?? 0)}`,
        `History Tag: ${group.rfpNo}-REMOVED`,
        ...(reason ? [`Reason: ${reason}`] : []),
      ],
      confirmLabel: 'Remove SOA & Keep History',
      tone: 'danger',
      onConfirm: async () => {
        setIsBusy(true);
        try {
          await removeSoaFromExistingRfp(
            dbConfig,
            group,
            row,
            reason,
            snapshot,
            currentUser.username
          );
          await onMutated(
            `Removed ${row.accountNo} (${row.month} ${row.year}) from RFP ${group.rfpNo} — archived as ${group.rfpNo}-REMOVED.`
          );
          onClose();
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to remove SOA from RFP.');
        } finally {
          setIsBusy(false);
        }
      },
    });
  };

  const isEbanking = payType.toLowerCase().includes('bank');

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label={`Edit RFP ${group.rfpNo}`}
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Edit RFP <span className="font-mono">{group.rfpNo}</span>
            </h3>
            <p className="text-xs text-slate-500">
              {group.developer} · {group.billerSummary} · {group.rows.length} active SOA(s) ·{' '}
              {formatPeso(group.totalAmount)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {!canBypassApproval && (
          <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-5 py-2 text-xs text-amber-900">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" />
            <span>
              <strong>Approval Required:</strong> Changes saved here will be submitted to the{' '}
              <strong>Approvals</strong> queue for review before updating the live RFP.
            </span>
          </div>
        )}

        {/* Mode Tabs */}
        <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 bg-slate-50 px-5 py-2">
          {canEditData && (
            <button
              type="button"
              onClick={() => setActiveTab('details')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                activeTab === 'details'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Pencil className="h-3.5 w-3.5" />
              Edit Details
            </button>
          )}
          {canAddSoa && (
            <button
              type="button"
              onClick={() => setActiveTab('add_soa')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                activeTab === 'add_soa'
                  ? 'bg-white text-blue-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              Add SOA ({eligibleToAdd.length})
            </button>
          )}
          {canRemoveSoa && (
            <button
              type="button"
              onClick={() => setActiveTab('remove_soa')}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors ${
                activeTab === 'remove_soa'
                  ? 'bg-white text-red-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Trash2 className="h-3.5 w-3.5" />
              Remove SOA &amp; History ({removedHistoryRows.length})
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {error && (
            <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* TAB 1: EDIT DETAILS */}
          {activeTab === 'details' && canEditData && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700">RFP Date</label>
                  <NumericDateInput
                    value={rfpDate}
                    onChange={setRfpDate}
                    aria-label="RFP Date"
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700">Pay Type</label>
                  <select
                    value={payType}
                    onChange={(e) => setPayType(e.target.value)}
                    className="mt-1 w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                  >
                    <option value="Cheque">Cheque</option>
                    <option value="E-Banking">E-Banking</option>
                    <option value="ADVANCE">ADVANCE</option>
                  </select>
                </div>
                {isEbanking && (
                  <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                    <span className="font-semibold text-slate-700">Expected Replenishment Date:</span>{' '}
                    Auto-calculated by `RFP_Request` sheet formula (`+4` business days from RFP Date).
                  </div>
                )}
              </div>

              <div>
                <h4 className="mb-2 text-xs font-semibold text-slate-800">
                  Active Line Amounts ({group.rows.length})
                </h4>
                <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                  {group.rows.map((r) => (
                    <div
                      key={r.rowIndex}
                      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono font-semibold text-slate-900">{r.accountNo}</div>
                        <div className="text-[11px] text-slate-500">
                          {r.month} {r.year} · {r.transactionType || 'Bills'} · {r.site || '—'}
                        </div>
                      </div>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={lineAmounts[r.rowIndex] ?? ''}
                        onChange={(e) =>
                          setLineAmounts((prev) => ({ ...prev, [r.rowIndex]: e.target.value }))
                        }
                        className="w-32 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-right font-mono text-xs tabular-nums text-slate-900"
                      />
                    </div>
                  ))}
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={handleSaveDetails}
                  className="rounded-md bg-blue-700 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  Save RFP Changes
                </button>
              </div>
            </div>
          )}

          {/* TAB 2: ADD SOA */}
          {activeTab === 'add_soa' && canAddSoa && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    type="text"
                    value={addSearch}
                    onChange={(e) => setAddSearch(e.target.value)}
                    placeholder="Search eligible same-Developer & same-Payee SOAs..."
                    className="w-full rounded-md border border-slate-300 bg-white pl-8 pr-7 py-1.5 text-xs text-slate-900"
                  />
                  {addSearch && (
                    <button
                      type="button"
                      onClick={() => setAddSearch('')}
                      aria-label="Clear search"
                      title="Clear search"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  disabled={isBusy || selectedAddKeys.size === 0}
                  onClick={handleAddSelectedSoas}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-800 disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Add Selected ({selectedAddKeys.size})
                </button>
              </div>

              {eligibleToAdd.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-300 px-4 py-8 text-center text-xs text-slate-500">
                  No additional eligible un-RFP'd SOAs match Developer{' '}
                  <strong>{group.developer}</strong> &amp; Payee{' '}
                  <strong>{group.billerSummary}</strong>.
                </div>
              ) : (
                <div className="max-h-72 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200">
                  {eligibleToAdd.map((item) => {
                    const checked = selectedAddKeys.has(item.key);
                    return (
                      <label
                        key={item.key}
                        className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-xs hover:bg-slate-50"
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setSelectedAddKeys((prev) => {
                                const next = new Set(prev);
                                if (next.has(item.key)) next.delete(item.key);
                                else next.add(item.key);
                                return next;
                              });
                            }}
                            className="mt-0.5 h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
                          />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono font-semibold text-slate-900">
                                {item.line.accountNo}
                              </span>
                              {item.smeType && (
                                <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-700">
                                  {item.smeType}
                                </span>
                              )}
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                                {item.statusLabel}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {item.line.month} {item.line.year} · {item.line.site || '—'} ·{' '}
                              {item.line.soaId}
                            </div>
                          </div>
                        </div>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                          {formatPeso(parseMoneyNumber(item.line.amount) ?? 0)}
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* TAB 3: REMOVE SOA & HISTORY */}
          {activeTab === 'remove_soa' && canRemoveSoa && (
            <div className="space-y-4">
              {group.rows.length <= 1 && (
                <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  This RFP only has 1 active SOA. To void the entire RFP, use{' '}
                  <strong>Cancel RFP</strong> instead.
                </div>
              )}

              <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
                {group.rows.map((r) => (
                  <div
                    key={r.rowIndex}
                    className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-semibold text-slate-900">
                        {r.accountNo}{' '}
                        <span className="font-sans font-normal text-slate-500">
                          · {r.month} {r.year} · {formatPeso(parseMoneyNumber(r.rfpAmount) ?? 0)}
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {r.requestId || '—'} · {r.transactionType || 'Bills'} · {r.site || '—'}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={removeReasons[r.rowIndex] || ''}
                        onChange={(e) =>
                          setRemoveReasons((prev) => ({ ...prev, [r.rowIndex]: e.target.value }))
                        }
                        placeholder="Optional reason..."
                        disabled={group.rows.length <= 1 || isBusy}
                        className="w-40 rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] text-slate-900 disabled:bg-slate-100"
                      />
                      <button
                        type="button"
                        disabled={group.rows.length <= 1 || isBusy}
                        onClick={() => handleRemoveRow(r)}
                        className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-semibold text-red-700 hover:bg-red-100 disabled:opacity-40"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Removed SOAs History */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                  <History className="h-3.5 w-3.5 text-slate-500" />
                  Removed SOAs History ({removedHistoryRows.length})
                </div>
                {removedHistoryRows.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No SOAs have been removed from RFP {group.rfpNo}.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50/60">
                    {removedHistoryRows.map((rem) => (
                      <div
                        key={rem.rowIndex}
                        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-semibold text-slate-800">
                              {rem.accountNo}
                            </span>
                            <span className="rounded bg-rose-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-rose-700">
                              {rem.rfpNo}
                            </span>
                            <span className="text-[11px] text-slate-500">
                              {rem.month} {rem.year}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-600">
                            {rem.rfpCancel || rem.rfpStatus}
                            {rem.rfpDate ? ` · Orig RFP Date: ${formatDisplayDate(rem.rfpDate)}` : ''}
                          </div>
                        </div>
                        <span className="font-mono text-xs font-medium text-slate-700 tabular-nums">
                          {formatPeso(parseMoneyNumber(rem.rfpAmount) ?? 0)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
