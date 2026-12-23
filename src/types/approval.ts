import { CreateRfpLineInput, SoaFormValues, TransferRfpTargetInput } from './billing';

export type ApprovalRequestType =
  | 'SOA_EDIT'
  | 'RFP_EDIT_DATA'
  | 'RFP_ADD_SOA'
  | 'RFP_REMOVE_SOA'
  | 'RFP_CANCEL'
  | 'RFP_TRANSFER';

export type ApprovalRequestStatus = 'Pending' | 'Approved' | 'Rejected' | 'Withdrawn';

export interface ApprovalDiffItem {
  field: string;
  before: string;
  after: string;
}

export interface ApprovalRequestRecord {
  rowIndex: number;
  approvalId: string;
  requestType: ApprovalRequestType;
  status: ApprovalRequestStatus;
  targetLabel: string;
  targetKey: string;
  summary: string;
  reason: string;
  diffJson: string;
  payloadJson: string;
  requestedBy: string;
  requestedByName: string;
  requestedAt: string;
  reviewedBy: string;
  reviewedAt: string;
  reviewerRemarks: string;
}

export interface SoaEditApprovalPayload {
  type: 'SOA_EDIT';
  rowIndex: number;
  soaId: string;
  form: SoaFormValues;
  liveHeaders?: string[];
}

export interface RfpEditDataApprovalPayload {
  type: 'RFP_EDIT_DATA';
  rfpNo: string;
  developer?: string;
  groupKey?: string;
  rfpDate: string;
  payType: string;
  expectedEbanking: string;
  lineAmountsBySoaId: Record<string, string>;
  lineAmountsByRowIndex: Record<number, string>;
}

export interface RfpAddSoaApprovalPayload {
  type: 'RFP_ADD_SOA';
  rfpNo: string;
  developer?: string;
  groupKey?: string;
  lines: CreateRfpLineInput[];
}

export interface RfpRemoveSoaApprovalPayload {
  type: 'RFP_REMOVE_SOA';
  rfpNo: string;
  developer?: string;
  groupKey?: string;
  targetRowIndex: number;
  targetSoaId: string;
  targetAccountNo: string;
  reason: string;
}

export interface RfpCancelApprovalPayload {
  type: 'RFP_CANCEL';
  rfpNo: string;
  developer?: string;
  groupKey?: string;
  cancelReason: string;
}

export interface RfpTransferApprovalPayload {
  type: 'RFP_TRANSFER';
  rfpNo: string;
  developer?: string;
  groupKey?: string;
  cancelReason: string;
  targets: TransferRfpTargetInput[];
}

export type ApprovalActionPayload =
  | SoaEditApprovalPayload
  | RfpEditDataApprovalPayload
  | RfpAddSoaApprovalPayload
  | RfpRemoveSoaApprovalPayload
  | RfpCancelApprovalPayload
  | RfpTransferApprovalPayload;

export const APPROVAL_REQUEST_TYPE_LABELS: Record<ApprovalRequestType, string> = {
  SOA_EDIT: 'SOA Edit',
  RFP_EDIT_DATA: 'RFP Edit Details',
  RFP_ADD_SOA: 'RFP Add SOA',
  RFP_REMOVE_SOA: 'RFP Remove SOA',
  RFP_CANCEL: 'RFP Cancellation',
  RFP_TRANSFER: 'RFP Transfer',
};
