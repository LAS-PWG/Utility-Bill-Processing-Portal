import {
  ApprovalActionPayload,
  ApprovalDiffItem,
  ApprovalRequestRecord,
  ApprovalRequestStatus,
  ApprovalRequestType,
} from '../types/approval';
import {
  addSoasToExistingRfp,
  cancelAndTransferRfpBatch,
  cancelRfpBatch,
  fetchBillingWorkspaceSnapshot,
  removeSoaFromExistingRfp,
  updateRfpMetadata,
  updateSoaRecord,
} from './billingService';
import { RfpBatchGroup } from '../types/billing';
import { DEFAULT_OPERATIONAL_SPREADSHEET_ID, DatabaseConfig } from './sheetsDatabase';
import { emitBillingSnapshotUpdate } from '../utils/snapshotBus';

function findActiveRfpGroupForApproval(
  rfpGroups: RfpBatchGroup[],
  payload: { rfpNo: string; developer?: string; groupKey?: string }
): RfpBatchGroup | undefined {
  const active = rfpGroups.filter((g) => !g.isCancelled);
  if (payload.groupKey) {
    const byKey = active.find((g) => g.groupKey === payload.groupKey);
    if (byKey) return byKey;
  }
  const targetNo = (payload.rfpNo || '').trim().toLowerCase();
  const targetDev = (payload.developer || '').trim().toLowerCase();
  if (targetDev) {
    const byDevAndNo = active.find(
      (g) =>
        g.rfpNo.trim().toLowerCase() === targetNo &&
        (g.developer || '').trim().toLowerCase() === targetDev
    );
    if (byDevAndNo) return byDevAndNo;
  }
  return active.find((g) => g.rfpNo.trim().toLowerCase() === targetNo);
}

type ApprovalListener = (pendingCount: number) => void;
const approvalListeners = new Set<ApprovalListener>();

export function subscribeApprovalQueueCount(listener: ApprovalListener): () => void {
  approvalListeners.add(listener);
  return () => {
    approvalListeners.delete(listener);
  };
}

export function publishApprovalQueueCount(pendingCount: number): void {
  for (const listener of approvalListeners) {
    try {
      listener(pendingCount);
    } catch {
      // ignore listener errors
    }
  }
}

async function callApprovalBridge<T = unknown>(
  dbConfig: DatabaseConfig,
  payload: Record<string, unknown>
): Promise<T> {
  if (dbConfig.mode !== 'apps_script' || !dbConfig.appsScriptUrl) {
    throw new Error('Approval requests require Apps Script Bridge mode.');
  }
  const response = await fetch(dbConfig.appsScriptUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({
      spreadsheetId: DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      ...payload,
    }),
  });
  const text = await response.text();
  let parsed: { ok?: boolean; error?: string; data?: T } | null = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Invalid response from Apps Script (${response.status}): ${text.slice(0, 160)}`);
  }
  if (!response.ok || !parsed?.ok) {
    throw new Error(parsed?.error || `Apps Script approval call failed (${response.status}).`);
  }
  return parsed.data as T;
}

export async function fetchApprovalRequests(
  dbConfig: DatabaseConfig
): Promise<ApprovalRequestRecord[]> {
  const data = await callApprovalBridge<{ headers: string[]; rows: ApprovalRequestRecord[] }>(
    dbConfig,
    { action: 'opsReadApprovalRequests' }
  );
  const rows = Array.isArray(data?.rows) ? data.rows : [];
  const pendingCount = rows.filter((r) => r.status === 'Pending').length;
  publishApprovalQueueCount(pendingCount);
  return rows;
}

export async function submitApprovalRequest(
  dbConfig: DatabaseConfig,
  input: {
    requestType: ApprovalRequestType;
    targetLabel: string;
    targetKey: string;
    summary: string;
    reason: string;
    diffs: ApprovalDiffItem[];
    payload: ApprovalActionPayload;
    requestedBy: string;
    requestedByName: string;
  }
): Promise<ApprovalRequestRecord> {
  const created = await callApprovalBridge<ApprovalRequestRecord>(dbConfig, {
    action: 'opsCreateApprovalRequest',
    request: {
      requestType: input.requestType,
      targetLabel: input.targetLabel,
      targetKey: input.targetKey,
      summary: input.summary,
      reason: input.reason,
      diffJson: JSON.stringify(input.diffs || []),
      payloadJson: JSON.stringify(input.payload),
      requestedBy: input.requestedBy,
      requestedByName: input.requestedByName,
    },
    auditMeta: {
      actorUsername: input.requestedBy,
      moduleSource: 'Approvals',
      summary: `Submitted ${input.requestType} approval request for ${input.targetLabel}`,
    },
  });

  // Refresh pending count badge asynchronously
  fetchApprovalRequests(dbConfig).catch(() => {});
  return created;
}

export async function resolveApprovalRequestStatus(
  dbConfig: DatabaseConfig,
  params: {
    approvalId: string;
    status: Exclude<ApprovalRequestStatus, 'Pending'>;
    reviewedBy: string;
    reviewerRemarks: string;
    expectedStatus?: ApprovalRequestStatus;
  }
): Promise<void> {
  await callApprovalBridge(dbConfig, {
    action: 'opsResolveApprovalRequest',
    approvalId: params.approvalId,
    status: params.status,
    reviewedBy: params.reviewedBy,
    reviewerRemarks: params.reviewerRemarks,
    expectedStatus: params.expectedStatus ?? 'Pending',
    auditMeta: {
      actorUsername: params.reviewedBy,
      moduleSource: 'Approvals',
      summary: `${params.status} approval request ${params.approvalId}${
        params.reviewerRemarks ? ` — ${params.reviewerRemarks}` : ''
      }`,
    },
  });
  fetchApprovalRequests(dbConfig).catch(() => {});
}

export function parseApprovalDiffs(diffJson: string): ApprovalDiffItem[] {
  if (!diffJson) return [];
  try {
    const parsed = JSON.parse(diffJson);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((d) => ({
      field: String(d?.field ?? ''),
      before: String(d?.before ?? ''),
      after: String(d?.after ?? ''),
    }));
  } catch {
    return [];
  }
}

export function parseApprovalPayload(payloadJson: string): ApprovalActionPayload | null {
  if (!payloadJson) return null;
  try {
    return JSON.parse(payloadJson) as ApprovalActionPayload;
  } catch {
    return null;
  }
}

/**
 * Executes an approved request against the latest live operational snapshot, then stamps the
 * Approval_Requests row as Approved. Verifies live Pending status first to prevent double execution.
 */
export async function approveAndExecuteRequest(
  dbConfig: DatabaseConfig,
  request: ApprovalRequestRecord,
  approverUsername: string,
  reviewerRemarks: string
): Promise<{ notice: string }> {
  // 1. Re-verify the request is still Pending on the server before executing any mutation
  const freshRequests = await fetchApprovalRequests(dbConfig);
  const liveReq = freshRequests.find((r) => r.approvalId === request.approvalId);
  if (!liveReq) {
    throw new Error(`Approval request ${request.approvalId} no longer exists.`);
  }
  if (liveReq.status !== 'Pending') {
    throw new Error(
      `Approval request ${request.approvalId} is already "${liveReq.status}" (reviewed by ${
        liveReq.reviewedBy || 'another user'
      }).`
    );
  }

  const payload = parseApprovalPayload(liveReq.payloadJson);
  if (!payload) {
    throw new Error(`Approval request ${request.approvalId} has an invalid or corrupted payload.`);
  }

  // 2. Fetch fresh operational snapshot so row indices and statuses are 100% up to date
  const snapshot = await fetchBillingWorkspaceSnapshot(
    dbConfig,
    DEFAULT_OPERATIONAL_SPREADSHEET_ID,
    { forceRefresh: true }
  );

  const auditTag = `Approved ${request.approvalId} by ${approverUsername} (Requested by ${request.requestedBy})`;
  let notice = '';

  switch (payload.type) {
    case 'SOA_EDIT': {
      const targetSoa =
        (payload.soaId
          ? snapshot.soaAll.find(
              (s) => s.soaId.trim().toLowerCase() === payload.soaId.trim().toLowerCase()
            )
          : undefined) || snapshot.soaAll.find((s) => s.rowIndex === payload.rowIndex);
      if (!targetSoa) {
        throw new Error(
          `Target SOA "${payload.soaId || `Row #${payload.rowIndex}`}" could not be found in the live SOA sheet.`
        );
      }
      await updateSoaRecord(
        dbConfig,
        targetSoa.rowIndex,
        payload.form,
        DEFAULT_OPERATIONAL_SPREADSHEET_ID,
        snapshot.soaHeaders.length > 0 ? snapshot.soaHeaders : payload.liveHeaders,
        snapshot
      );
      notice = `Approved & updated SOA ${targetSoa.soaId || targetSoa.accountNo}.`;
      break;
    }

    case 'RFP_EDIT_DATA': {
      const liveGroup = findActiveRfpGroupForApproval(snapshot.rfpGroups, payload);
      if (!liveGroup) {
        throw new Error(`Active RFP "${payload.rfpNo}" could not be found (it may have been cancelled).`);
      }
      // Map line amounts onto live rowIndex by SOA ID first, falling back to stored rowIndex
      const resolvedAmounts: Record<number, string> = {};
      for (const row of liveGroup.rows) {
        const key = (row.requestId || '').trim().toLowerCase();
        if (key && payload.lineAmountsBySoaId && payload.lineAmountsBySoaId[key] !== undefined) {
          resolvedAmounts[row.rowIndex] = payload.lineAmountsBySoaId[key];
        } else if (
          payload.lineAmountsByRowIndex &&
          payload.lineAmountsByRowIndex[row.rowIndex] !== undefined
        ) {
          resolvedAmounts[row.rowIndex] = payload.lineAmountsByRowIndex[row.rowIndex];
        }
      }
      await updateRfpMetadata(
        dbConfig,
        liveGroup,
        {
          rfpDate: payload.rfpDate,
          payType: payload.payType,
          expectedEbanking: payload.expectedEbanking,
          lineAmountsByRowIndex: resolvedAmounts,
        },
        snapshot,
        approverUsername
      );
      notice = `Approved & updated RFP ${liveGroup.rfpNo} (${liveGroup.developer}) details.`;
      break;
    }

    case 'RFP_ADD_SOA': {
      const liveGroup = findActiveRfpGroupForApproval(snapshot.rfpGroups, payload);
      if (!liveGroup) {
        throw new Error(`Active RFP "${payload.rfpNo}" could not be found (it may have been cancelled).`);
      }
      const res = await addSoasToExistingRfp(
        dbConfig,
        liveGroup,
        payload.lines,
        snapshot,
        approverUsername
      );
      notice = `Approved & added ${res.addedCount} SOA(s) to RFP ${liveGroup.rfpNo} (${liveGroup.developer}).`;
      break;
    }

    case 'RFP_REMOVE_SOA': {
      const liveGroup = findActiveRfpGroupForApproval(snapshot.rfpGroups, payload);
      if (!liveGroup) {
        throw new Error(`Active RFP "${payload.rfpNo}" could not be found (it may have been cancelled).`);
      }
      const targetRow =
        (payload.targetSoaId
          ? liveGroup.rows.find(
              (r) => r.requestId.trim().toLowerCase() === payload.targetSoaId.trim().toLowerCase()
            )
          : undefined) || liveGroup.rows.find((r) => r.rowIndex === payload.targetRowIndex);
      if (!targetRow) {
        throw new Error(
          `SOA "${payload.targetSoaId || payload.targetAccountNo}" is no longer in RFP ${liveGroup.rfpNo}.`
        );
      }
      await removeSoaFromExistingRfp(
        dbConfig,
        liveGroup,
        targetRow,
        `${payload.reason} [${auditTag}]`,
        snapshot,
        approverUsername
      );
      notice = `Approved & removed ${targetRow.requestId || targetRow.accountNo} from RFP ${liveGroup.rfpNo} (${liveGroup.developer}).`;
      break;
    }

    case 'RFP_CANCEL': {
      const liveGroup = findActiveRfpGroupForApproval(snapshot.rfpGroups, payload);
      if (!liveGroup) {
        throw new Error(`Active RFP "${payload.rfpNo}" could not be found (it may already be cancelled).`);
      }
      const combinedReason = payload.cancelReason
        ? `${payload.cancelReason} [${auditTag}]`
        : auditTag;
      await cancelRfpBatch(dbConfig, liveGroup, snapshot, approverUsername, combinedReason);
      notice = `Approved & cancelled RFP ${liveGroup.rfpNo} (${liveGroup.developer}).`;
      break;
    }

    case 'RFP_TRANSFER': {
      const liveGroup = findActiveRfpGroupForApproval(snapshot.rfpGroups, payload);
      if (!liveGroup) {
        throw new Error(`Active RFP "${payload.rfpNo}" could not be found (it may already be cancelled).`);
      }
      const combinedReason = payload.cancelReason
        ? `${payload.cancelReason} [${auditTag}]`
        : auditTag;
      const res = await cancelAndTransferRfpBatch(
        dbConfig,
        liveGroup,
        payload.targets,
        snapshot,
        approverUsername,
        combinedReason
      );
      notice = `Approved & transferred RFP ${liveGroup.rfpNo} (${liveGroup.developer}) → ${res.createdRfpNos.join(', ')}.`;
      break;
    }

    default:
      throw new Error(`Unsupported approval payload type.`);
  }

  // 3. Mark the approval request Approved
  await resolveApprovalRequestStatus(dbConfig, {
    approvalId: request.approvalId,
    status: 'Approved',
    reviewedBy: approverUsername,
    reviewerRemarks: reviewerRemarks.trim(),
    expectedStatus: 'Pending',
  });

  // 4. Refresh operational snapshot so badges across the portal stay in sync
  try {
    const refreshed = await fetchBillingWorkspaceSnapshot(
      dbConfig,
      DEFAULT_OPERATIONAL_SPREADSHEET_ID,
      { forceRefresh: true }
    );
    emitBillingSnapshotUpdate(refreshed);
  } catch {
    // non-fatal
  }

  return { notice };
}
