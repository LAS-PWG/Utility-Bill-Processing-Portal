import {
  normalizeAccountKey,
  normalizeMonthName,
  normalizeYearValue,
  parseMoneyNumber,
  parsePartialPaymentTranches,
  parseSheetDateToIso,
} from './billingService';
import { DEFAULT_OPERATIONAL_SPREADSHEET_ID } from './sheetsDatabase';

export type GcashEntryType = 'CREDIT' | 'DEBIT' | 'OPENING';

export interface GcashLedgerConfig {
  cutoffDateIso: string; // Payments strictly > cutoffDateIso are auto-extracted from Online_Payment
  trackedSourceFunds: string[]; // Case-insensitive matches (e.g. ["GCash", "Rej GCash"])
  openingBalance: number;
}

export interface GcashLedgerEntry {
  id: string;
  origin: 'manual' | 'online_desk';
  rowIndex?: number; // Present for manual GCash_Ledger rows (for delete)
  entryId: string;
  dateIso: string;
  type: GcashEntryType;
  amount: number; // Always positive
  creditAmount: number;
  debitAmount: number;
  runningBalance: number;
  payeeOrSource: string;
  accountOrRef: string;
  remarks: string;
  sourceFund: string;
  screenshotLink: string;
  encodedBy: string;
  feeBreakdown?: string;
}

export interface GcashDailySummaryRow {
  dateIso: string;
  creditTotal: number;
  debitTotal: number;
  endBalance: number;
  creditRemarks: string;
  debitRemarks: string;
  txCount: number;
  entries: GcashLedgerEntry[];
}

export interface GcashLedgerWorkspace {
  config: GcashLedgerConfig;
  entries: GcashLedgerEntry[]; // Newest-first for display, each carrying accurate chronological runningBalance
  dailySummary: GcashDailySummaryRow[]; // Newest-first
  currentBalance: number;
  totalCredits: number;
  totalDebits: number;
  manualCount: number;
  autoDebitCount: number;
  detectedOnlineFunds: string[]; // Distinct Source Funds seen in Online_Payment (for Settings picker)
}

interface RawTabPayload {
  headers: string[];
  rows: Array<{ rowIndex: number; values: string[] }>;
}

interface RawGcashWorkspaceResponse {
  config: GcashLedgerConfig;
  ledger: RawTabPayload;
  onlinePayment: RawTabPayload;
  soa: RawTabPayload;
}

async function postGcashBridge<T>(appsScriptUrl: string, payload: Record<string, unknown>): Promise<T> {
  const res = await fetch(appsScriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
  });
  const json = await res.json();
  if (!json?.ok) {
    throw new Error(json?.error || 'GCash Ledger request failed.');
  }
  return json.data as T;
}

function makeHeaderIdx(headers: string[]): Map<string, number> {
  const m = new Map<string, number>();
  (headers || []).forEach((h, i) => {
    const key = String(h || '')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (key && !m.has(key)) m.set(key, i);
  });
  return m;
}

function readCell(values: string[], idxMap: Map<string, number>, aliases: string[]): string {
  for (const a of aliases) {
    const k = a.toLowerCase().replace(/[^a-z0-9]/g, '');
    const i = idxMap.get(k);
    if (i !== undefined && values[i] !== undefined) {
      const s = String(values[i] || '').trim();
      if (s !== '') return s;
    }
  }
  return '';
}

function matchesTrackedFund(sourceFund: string, trackedList: string[]): boolean {
  const sf = (sourceFund || '').trim().toLowerCase();
  if (!sf) return false;
  if (!trackedList || trackedList.length === 0) return sf.includes('gcash');
  return trackedList.some((pattern) => {
    const p = pattern.trim().toLowerCase();
    return Boolean(p) && (sf === p || sf.includes(p));
  });
}

function buildGcashWorkspaceFromRaw(raw: RawGcashWorkspaceResponse): GcashLedgerWorkspace {
  const config: GcashLedgerConfig = {
    cutoffDateIso: raw.config?.cutoffDateIso || '2026-12-30',
    trackedSourceFunds:
      Array.isArray(raw.config?.trackedSourceFunds) && raw.config.trackedSourceFunds.length > 0
        ? raw.config.trackedSourceFunds
        : ['GCash', 'Rej GCash'],
    openingBalance: Number(raw.config?.openingBalance || 0) || 0,
  };

  const merged: Array<Omit<GcashLedgerEntry, 'runningBalance'>> = [];

  // 1. Parse manual GCash_Ledger rows (supports both unified Type+Amount and legacy Credit/Debit columns)
  const lh = makeHeaderIdx(raw.ledger?.headers || []);
  let manualCount = 0;
  for (const r of raw.ledger?.rows || []) {
    const v = r.values || [];
    const dateRaw = readCell(v, lh, ['Date', 'Tx Date', 'Transaction Date']);
    const dateIso = parseSheetDateToIso(dateRaw) || dateRaw;
    if (!dateIso) continue;

    const entryId = readCell(v, lh, ['EntryID', 'Entry ID', 'ID']) || `ROW-${r.rowIndex}`;
    const typeRaw = readCell(v, lh, ['Type', 'Tx Type', 'Entry Type']).toUpperCase();
    const amtRaw = parseMoneyNumber(readCell(v, lh, ['Amount'])) ?? 0;
    const creditColAmt = parseMoneyNumber(readCell(v, lh, ['Credit'])) ?? 0;
    const debitColAmt = parseMoneyNumber(readCell(v, lh, ['Debit'])) ?? 0;
    const payeeOrSource = readCell(v, lh, ['Payee / Source', 'Payee', 'Source', 'Particulars']);
    const accountOrRef = readCell(v, lh, ['Account / Ref No', 'Ref No', 'Ref', 'Account', 'Account No']);
    const remarks = readCell(v, lh, ['Remarks', 'Notes', 'Credit Remarks', 'Debit Remarks']);
    const sourceFund = readCell(v, lh, ['SourceFund', 'Source Fund']) || 'GCash';
    const screenshotLink = readCell(v, lh, ['ScreenshotLink', 'Screen Shot', 'Screenshot', 'Link']);
    const encodedBy = readCell(v, lh, ['EncodedBy', 'Encoded By', 'User']);

    if (typeRaw === 'CREDIT' || typeRaw === 'DEBIT' || typeRaw === 'OPENING') {
      const amount = amtRaw > 0 ? amtRaw : typeRaw === 'DEBIT' ? debitColAmt : creditColAmt;
      if (amount <= 0 && typeRaw !== 'OPENING') continue;
      manualCount += 1;
      merged.push({
        id: `man-${r.rowIndex}-${entryId}`,
        origin: 'manual',
        rowIndex: r.rowIndex,
        entryId,
        dateIso,
        type: typeRaw as GcashEntryType,
        amount,
        creditAmount: typeRaw === 'DEBIT' ? 0 : amount,
        debitAmount: typeRaw === 'DEBIT' ? amount : 0,
        payeeOrSource,
        accountOrRef,
        remarks,
        sourceFund,
        screenshotLink,
        encodedBy,
      });
    } else {
      // Fallback if user pasted legacy separate Credit & Debit columns directly into GCash_Ledger
      const creditRem = readCell(v, lh, ['Credit Remarks', 'Remarks']);
      const debitRem = readCell(v, lh, ['Debit Remarks', 'Remarks']);
      if (creditColAmt > 0) {
        manualCount += 1;
        merged.push({
          id: `man-c-${r.rowIndex}`,
          origin: 'manual',
          rowIndex: r.rowIndex,
          entryId: `${entryId}-C`,
          dateIso,
          type: 'CREDIT',
          amount: creditColAmt,
          creditAmount: creditColAmt,
          debitAmount: 0,
          payeeOrSource: payeeOrSource || creditRem || 'Inward Fund',
          accountOrRef,
          remarks: creditRem,
          sourceFund,
          screenshotLink,
          encodedBy,
        });
      }
      if (debitColAmt > 0) {
        manualCount += 1;
        merged.push({
          id: `man-d-${r.rowIndex}`,
          origin: 'manual',
          rowIndex: r.rowIndex,
          entryId: `${entryId}-D`,
          dateIso,
          type: 'DEBIT',
          amount: debitColAmt,
          creditAmount: 0,
          debitAmount: debitColAmt,
          payeeOrSource: payeeOrSource || debitRem || 'Disbursement',
          accountOrRef,
          remarks: debitRem,
          sourceFund,
          screenshotLink,
          encodedBy,
        });
      }
    }
  }

  // 2. Index SOA-FEE-... rows so Online Desk Penalties/Surcharges are included in post-cutoff debits
  const sh = makeHeaderIdx(raw.soa?.headers || []);
  const deskFeesByPeriodAcct = new Map<string, Array<{ id: string; type: string; amount: number }>>();
  for (const r of raw.soa?.rows || []) {
    const v = r.values || [];
    const sid = readCell(v, sh, ['SOA ID', 'Request ID']);
    if (!/^soa-fee-/i.test(sid)) continue;
    const type = readCell(v, sh, ['Type', 'Transaction Type']);
    if (/cancel/i.test(type)) continue;
    const acct = readCell(v, sh, ['Account No', 'Account_No', 'AccountNo']);
    const yr = normalizeYearValue(readCell(v, sh, ['Year']));
    const mo = normalizeMonthName(readCell(v, sh, ['Month'])).toLowerCase();
    const amt = parseMoneyNumber(readCell(v, sh, ['Total Due', 'Current Due', 'Amount'])) ?? 0;
    if (!acct || amt <= 0) continue;
    const pk = `${normalizeAccountKey(acct)}|${yr}|${mo}`;
    const list = deskFeesByPeriodAcct.get(pk) || [];
    list.push({ id: sid.toLowerCase(), type, amount: amt });
    deskFeesByPeriodAcct.set(pk, list);
  }

  // 3. Extract post-cutoff (> cutoffDateIso) Online Desk debits matching trackedSourceFunds
  const oh = makeHeaderIdx(raw.onlinePayment?.headers || []);
  const opSoaIds = new Set<string>();
  const detectedFundSet = new Set<string>();
  for (const r of raw.onlinePayment?.rows || []) {
    const v = r.values || [];
    const sid = readCell(v, oh, ['SOA ID', 'Request ID']).toLowerCase();
    if (sid) opSoaIds.add(sid);
    const sf = readCell(v, oh, ['Source Fund', 'Channel / Source Fund']);
    if (sf) detectedFundSet.add(sf);
  }

  const consumedFeeIds = new Set<string>();
  let autoDebitCount = 0;

  // 2b. Extract post-cutoff Manual Loss SOAs (SOA-LOSS-...) paid from a tracked GCash fund
  for (const r of raw.soa?.rows || []) {
    const v = r.values || [];
    const sid = readCell(v, sh, ['SOA ID', 'Request ID']);
    if (!/^soa-loss-/i.test(sid)) continue;
    if (opSoaIds.has(sid.toLowerCase())) continue;
    const type = readCell(v, sh, ['Type', 'Transaction Type']);
    if (type.toLowerCase() === 'cancelled') continue;
    const lossStatus = readCell(v, sh, ['Loss Status', 'Is Loss']);
    if (!/^loss|tagged\s*as\s*loss/i.test(lossStatus)) continue;
    const lossDateIso =
      parseSheetDateToIso(readCell(v, sh, ['Loss Date', 'Due Date'])) || '';
    if (!lossDateIso) continue;
    if (config.cutoffDateIso && lossDateIso <= config.cutoffDateIso) continue;
    const sf = readCell(v, sh, ['Loss Source Fund', 'Source Fund']);
    if (sf) detectedFundSet.add(sf);
    if (!matchesTrackedFund(sf, config.trackedSourceFunds)) continue;
    const amt = parseMoneyNumber(readCell(v, sh, ['Total Due', 'Current Due', 'Amount'])) ?? 0;
    if (!(amt > 0)) continue;

    autoDebitCount += 1;
    merged.push({
      id: `loss-${r.rowIndex}-${sid}`,
      origin: 'online_desk',
      entryId: sid,
      dateIso: lossDateIso,
      type: 'DEBIT',
      amount: amt,
      creditAmount: 0,
      debitAmount: amt,
      payeeOrSource: readCell(v, sh, ['Payee', 'Biller']) || `Loss · ${type}`,
      accountOrRef: [readCell(v, sh, ['Account No']), type].filter(Boolean).join(' · '),
      remarks: readCell(v, sh, ['Loss Reason']) || `Loss (${type})`,
      sourceFund: sf,
      screenshotLink: '',
      encodedBy: readCell(v, sh, ['Loss By']) || 'Loss',
    });
  }

  for (const r of raw.onlinePayment?.rows || []) {
    const v = r.values || [];
    const status = readCell(v, oh, ['Status', 'Payment Status']);
    const stLow = status.toLowerCase();
    if (/moved to che|cancel|zero bill|consolidated into/i.test(stLow)) continue;

    const soaId = readCell(v, oh, ['SOA ID', 'Request ID']);
    const acct = readCell(v, oh, ['Account No', 'Account_No', 'AccountNo']);
    const payee = readCell(v, oh, ['Payee', 'Biller']);
    const yr = normalizeYearValue(readCell(v, oh, ['Year']));
    const mo = normalizeMonthName(readCell(v, oh, ['Month']));
    const partialJsonRaw = readCell(v, oh, ['Partial Payments JSON', 'PartialPaymentsJSON']);
    const partialTranches = parsePartialPaymentTranches(partialJsonRaw);

    // If this row has recorded partial payment tranches, extract EACH tranche individually
    // (works for both Partially Paid Online and completed Paid Online multi-tranche bills).
    if (partialTranches.length > 0) {
      for (let ti = 0; ti < partialTranches.length; ti++) {
        const tr = partialTranches[ti];
        const trDateIso = parseSheetDateToIso(tr.paymentDate) || tr.paymentDate;
        if (!trDateIso) continue;
        if (config.cutoffDateIso && trDateIso <= config.cutoffDateIso) continue;
        const trFund = tr.sourceFund || readCell(v, oh, ['Source Fund', 'Channel / Source Fund']);
        if (trFund) detectedFundSet.add(trFund);
        if (!matchesTrackedFund(trFund, config.trackedSourceFunds)) continue;
        if (!(tr.amount > 0)) continue;

        const feeParts: string[] = [];
        if (tr.transactionFee > 0) feeParts.push(`Tx: ₱${tr.transactionFee.toFixed(2)}`);
        if (tr.transferFee > 0) feeParts.push(`Transfer: ₱${tr.transferFee.toFixed(2)}`);
        const totalDebit = Number((tr.amount + tr.transactionFee + tr.transferFee).toFixed(2));
        const isFinalFull = !stLow.includes('partially paid') && ti === partialTranches.length - 1;
        const trancheTag = isFinalFull
          ? `Partial ${ti + 1}/${partialTranches.length} (Final)`
          : `Partial #${ti + 1}`;
        const trRemarks = [trancheTag, tr.remarks].filter(Boolean).join(' · ');

        autoDebitCount += 1;
        merged.push({
          id: `op-${r.rowIndex}-tr-${ti + 1}-${soaId}`,
          origin: 'online_desk',
          entryId: soaId ? `${soaId}-P${ti + 1}` : `OP-${r.rowIndex}-P${ti + 1}`,
          dateIso: trDateIso,
          type: 'DEBIT',
          amount: totalDebit,
          creditAmount: 0,
          debitAmount: totalDebit,
          payeeOrSource: payee || acct || 'Online Utility Payment',
          accountOrRef: [acct, mo && yr ? `${mo} ${yr}` : '', tr.paymentRef ? `Ref ${tr.paymentRef}` : '']
            .filter(Boolean)
            .join(' · '),
          remarks: trRemarks,
          sourceFund: trFund,
          screenshotLink: '',
          encodedBy: tr.paidBy || 'Online Desk',
          feeBreakdown: feeParts.length > 0 ? feeParts.join(' · ') : undefined,
        });
      }
      continue;
    }

    const payDateRaw = readCell(v, oh, ['Payment Date', 'Date Paid', 'Paid Date']);
    const payDateIso = parseSheetDateToIso(payDateRaw) || '';
    if (!payDateIso) continue;

    // Strictly AFTER cutoffDateIso (historical <= cutoff already in manual GCash_Ledger)
    if (config.cutoffDateIso && payDateIso <= config.cutoffDateIso) continue;

    const sf = readCell(v, oh, ['Source Fund', 'Channel / Source Fund']);
    if (!matchesTrackedFund(sf, config.trackedSourceFunds)) continue;

    const actualPaid =
      parseMoneyNumber(readCell(v, oh, ['Actual Amount Paid', 'Actual Paid'])) ??
      parseMoneyNumber(readCell(v, oh, ['Total Due', 'Total Amount', 'Amount'])) ??
      0;
    if (actualPaid <= 0) continue;

    let txFee = parseMoneyNumber(readCell(v, oh, ['Transaction Fee', 'Tx Fee'])) ?? 0;
    let trFee = parseMoneyNumber(readCell(v, oh, ['Transfer Fee'])) ?? 0;
    let otherFees = 0;
    const feeParts: string[] = [];

    const pk = `${normalizeAccountKey(acct)}|${yr}|${mo.toLowerCase()}`;
    for (const f of deskFeesByPeriodAcct.get(pk) || []) {
      if (opSoaIds.has(f.id) || consumedFeeIds.has(f.id)) continue;
      consumedFeeIds.add(f.id);
      const tLow = f.type.toLowerCase();
      if (tLow === 'transaction fee') {
        if (txFee <= 0) txFee = f.amount;
      } else if (tLow === 'transfer fee') {
        if (trFee <= 0) trFee = f.amount;
      } else {
        otherFees = Number((otherFees + f.amount).toFixed(2));
        feeParts.push(`${f.type}: ₱${f.amount.toFixed(2)}`);
      }
    }
    if (txFee > 0) feeParts.unshift(`Tx: ₱${txFee.toFixed(2)}`);
    if (trFee > 0) feeParts.unshift(`Transfer: ₱${trFee.toFixed(2)}`);

    const totalDebit = Number((actualPaid + txFee + trFee + otherFees).toFixed(2));
    const payRef = readCell(v, oh, ['Payment Ref / OR', 'Payment Ref']);
    const remarks = readCell(v, oh, ['Payment Remarks', 'Remarks']);
    const paidBy = readCell(v, oh, ['Paid By']);

    autoDebitCount += 1;
    merged.push({
      id: `op-${r.rowIndex}-${soaId}`,
      origin: 'online_desk',
      entryId: soaId || `OP-${r.rowIndex}`,
      dateIso: payDateIso,
      type: 'DEBIT',
      amount: totalDebit,
      creditAmount: 0,
      debitAmount: totalDebit,
      payeeOrSource: payee || acct || 'Online Utility Payment',
      accountOrRef: [acct, mo && yr ? `${mo} ${yr}` : '', payRef ? `Ref ${payRef}` : '']
        .filter(Boolean)
        .join(' · '),
      remarks: remarks || (feeParts.length > 0 ? `Incl. ${feeParts.join(', ')}` : ''),
      sourceFund: sf,
      screenshotLink: '',
      encodedBy: paidBy || 'Online Desk',
      feeBreakdown: feeParts.length > 0 ? feeParts.join(' · ') : undefined,
    });
  }

  // 4. Sort chronologically (OPENING first, then CREDIT before DEBIT on the same date) & compute running balance
  const typeRank = (t: GcashEntryType) => (t === 'OPENING' ? 0 : t === 'CREDIT' ? 1 : 2);
  const chrono = [...merged].sort(
    (a, b) =>
      a.dateIso.localeCompare(b.dateIso) ||
      typeRank(a.type) - typeRank(b.type) ||
      (a.rowIndex || 999999) - (b.rowIndex || 999999)
  );

  let running = Number(config.openingBalance || 0);
  let totalCredits = 0;
  let totalDebits = 0;
  const withBalance: GcashLedgerEntry[] = [];

  for (const item of chrono) {
    if (item.type === 'OPENING') {
      running = Number((running + item.amount).toFixed(2));
      totalCredits = Number((totalCredits + item.amount).toFixed(2));
    } else if (item.type === 'CREDIT') {
      running = Number((running + item.amount).toFixed(2));
      totalCredits = Number((totalCredits + item.amount).toFixed(2));
    } else {
      running = Number((running - item.amount).toFixed(2));
      totalDebits = Number((totalDebits + item.amount).toFixed(2));
    }
    withBalance.push({
      ...item,
      runningBalance: running,
    });
  }

  // 5. Build Daily Summary (matching user's current GCash Ledger tab!)
  const dailyMap = new Map<string, GcashDailySummaryRow>();
  for (const e of withBalance) {
    const cur = dailyMap.get(e.dateIso) || {
      dateIso: e.dateIso,
      creditTotal: 0,
      debitTotal: 0,
      endBalance: e.runningBalance,
      creditRemarks: '',
      debitRemarks: '',
      txCount: 0,
      entries: [],
    };
    cur.creditTotal = Number((cur.creditTotal + e.creditAmount).toFixed(2));
    cur.debitTotal = Number((cur.debitTotal + e.debitAmount).toFixed(2));
    cur.endBalance = e.runningBalance;
    cur.txCount += 1;
    cur.entries.push(e);
    if (e.creditAmount > 0 && e.remarks) {
      const existingParts = cur.creditRemarks ? cur.creditRemarks.split('; ') : [];
      if (!existingParts.includes(e.remarks)) {
        cur.creditRemarks = cur.creditRemarks ? `${cur.creditRemarks}; ${e.remarks}` : e.remarks;
      }
    }
    if (e.debitAmount > 0 && e.origin === 'manual' && e.remarks) {
      const existingParts = cur.debitRemarks ? cur.debitRemarks.split('; ') : [];
      if (!existingParts.includes(e.remarks)) {
        cur.debitRemarks = cur.debitRemarks ? `${cur.debitRemarks}; ${e.remarks}` : e.remarks;
      }
    }
    dailyMap.set(e.dateIso, cur);
  }

  const dailySummary = Array.from(dailyMap.values()).sort((a, b) =>
    b.dateIso.localeCompare(a.dateIso)
  );
  // Reverse entries inside each day & top-level list so newest transactions appear first
  for (const d of dailySummary) {
    d.entries.reverse();
  }

  return {
    config,
    entries: [...withBalance].reverse(),
    dailySummary,
    currentBalance: running,
    totalCredits,
    totalDebits,
    manualCount,
    autoDebitCount,
    detectedOnlineFunds: Array.from(detectedFundSet).sort((a, b) => a.localeCompare(b)),
  };
}

export async function fetchPortalGcashLedger(appsScriptUrl: string): Promise<GcashLedgerWorkspace> {
  const raw = await postGcashBridge<RawGcashWorkspaceResponse>(appsScriptUrl, {
    action: 'opsReadGcashLedger',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
  });
  return buildGcashWorkspaceFromRaw(raw);
}

export async function fetchDeskGcashLedger(
  appsScriptUrl: string,
  token: string
): Promise<GcashLedgerWorkspace> {
  const raw = await postGcashBridge<RawGcashWorkspaceResponse>(appsScriptUrl, {
    action: 'deskReadGcashLedger',
    token,
  });
  return buildGcashWorkspaceFromRaw(raw);
}

export async function appendGcashLedgerEntry(
  appsScriptUrl: string,
  actorUsername: string,
  entry: {
    date: string;
    type: GcashEntryType;
    amount: number;
    payeeOrSource: string;
    accountOrRef?: string;
    remarks?: string;
    sourceFund?: string;
    screenshotLink?: string;
  }
): Promise<{ rowIndex: number; entryId: string }> {
  return postGcashBridge(appsScriptUrl, {
    action: 'opsAppendGcashLedger',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    record: { ...entry, encodedBy: actorUsername },
    auditMeta: {
      actorUsername,
      moduleSource: 'GCash Ledger',
      summary: `Added GCash ${entry.type} ₱${entry.amount.toFixed(2)}`,
    },
  });
}

export async function deleteGcashLedgerEntry(
  appsScriptUrl: string,
  actorUsername: string,
  rowIndex: number,
  entryId: string
): Promise<{ deleted: boolean }> {
  return postGcashBridge(appsScriptUrl, {
    action: 'opsDeleteGcashLedger',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    rowIndex,
    entryId,
    auditMeta: {
      actorUsername,
      moduleSource: 'GCash Ledger',
      summary: `Deleted GCash Ledger entry ${entryId}`,
    },
  });
}

export async function saveGcashLedgerConfig(
  appsScriptUrl: string,
  actorUsername: string,
  config: Partial<GcashLedgerConfig>
): Promise<GcashLedgerConfig> {
  return postGcashBridge(appsScriptUrl, {
    action: 'opsSaveGcashConfig',
    spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    ...config,
    auditMeta: {
      actorUsername,
      moduleSource: 'GCash Ledger',
      summary: `Updated GCash Ledger settings`,
    },
  });
}
