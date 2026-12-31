import { OnlineDeskTab } from '../services/onlineDeskService';

export type ExpRoute =
  | 'overview'
  | 'bill_intake'
  | 'create_rfp'
  | 'soa_directory'
  | 'online_pay'
  | 'online_desk'
  | 'gcash_ledger'
  | 'cv_releases'
  | 'reports'
  | 'approvals'
  | 'accounts'
  | 'legacy_cutover'
  | 'change_log'
  | 'admin';

export type ExpReportTab =
  | 'account_ledger'
  | 'cv_report'
  | 'hart_report'
  | 'online_report'
  | 'historical_archive';

export interface ExpRouteIntent {
  route: ExpRoute;
  search?: string;
  rfpTab?: 'create' | 'releasing' | 'or_register' | 'replenishment' | 'cancelled_history';
  deskTab?: OnlineDeskTab;
  reportTab?: ExpReportTab;
}

export interface ExpPermissions {
  isViewer: boolean;
  canAccessSoa: boolean;
  canEditSoa: boolean;
  canAccessSoaDirectory: boolean;
  canEditSoaDirectory: boolean;
  canContestSoa: boolean;
  canAccessOnlinePayment: boolean;
  canQueueOnlinePay: boolean;
  canDeferOverride: boolean;
  canSyncOnlinePrf: boolean;
  canAccessOnlineDesk: boolean;
  canViewDeskToPay: boolean;
  canTagDeskToPay: boolean;
  canViewDeskForRfp: boolean;
  canViewDeskLiquidation: boolean;
  canTagDeskLiquidation: boolean;
  canViewDeskBorrowed: boolean;
  canTagDeskBorrowed: boolean;
  canAccessGcash: boolean;
  canManageGcash: boolean;
  canViewLosses: boolean;
  canManageLosses: boolean;
  deskRoleScope: 'online_payer' | 'liquidation_gl' | 'all';
  deskReadOnly: boolean;
  canAccessCreateRfp: boolean;
  canCreateRfp: boolean;
  canAccessCvReleases: boolean;
  canRecordCv: boolean;
  canEditRfpData: boolean;
  canAddRfpSoa: boolean;
  canRemoveRfpSoa: boolean;
  canCancelRfp: boolean;
  canForceAdvOrZero: boolean;
  canAccessRfpOr: boolean;
  canViewReplenishment: boolean;
  canTagReplenishment: boolean;
  canViewCancelledRfps: boolean;
  canAccessReports: boolean;
  canViewAccountLedgerReport: boolean;
  canViewCvReport: boolean;
  canViewHartReport: boolean;
  canViewOnlineReport: boolean;
  canViewHistoricalArchive: boolean;
  canBypassApproval: boolean;
  canForceUnlock: boolean;
  canOverrideSoaTotal: boolean;
  canAccessApprovals: boolean;
  canApproveRequests: boolean;
  canAccessAccounts: boolean;
  canAccessLegacyCutover: boolean;
  canAccessChangeLog: boolean;
  canAccessAdmin: boolean;
}
