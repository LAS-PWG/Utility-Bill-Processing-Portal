import { MigratedBillRecord } from './billing';

export const HISTORICAL_ARCHIVE_SPREADSHEET_ID =
  '1JFxI__BlBvGBoYdfp6mhghPw1qb19ptO4ENDIM0z4mc';

export type ArchiveYearStatus =
  | 'Not_Archived'
  | 'Active_Moving'
  | 'Unlocked'
  | 'Locked'
  | 'Closed_Out'
  | string;

export interface ArchiveManifestEntry {
  year: string;
  tabName: string;
  rowCount: number;
  totalAmount: number;
  totalRfpAmount: number;
  sourceSummary: string;
  status: ArchiveYearStatus;
  lastSyncedAt: string;
  lastSyncedBy: string;
  closeoutAt: string;
  closeoutBy: string;
  tabExists: boolean;
}

export interface ArchiveManifestResponse {
  spreadsheetId: string;
  spreadsheetTitle: string;
  entries: ArchiveManifestEntry[];
  checkedAt: string;
}

export interface ArchiveYearDiscovery {
  year: string;
  sourceStrategy: string;
  databaseMonths: string[];
  databaseBlockCount: number;
  databaseDetectedFields: string[];
  archiveTabName: string;
  archiveExists: boolean;
  archiveRowCount: number;
  archiveTotalAmount: number;
  archiveStatus: ArchiveYearStatus;
  lastSyncedAt: string;
  closeoutAt: string;
}

export interface ArchiveSourceInspection {
  legacySpreadsheetId: string;
  legacySpreadsheetTitle: string;
  archiveSpreadsheetId: string;
  archiveSpreadsheetTitle: string;
  databaseFound: boolean;
  databaseAccountRows: number;
  databaseTotalColumns: number;
  rfpRequestFound: boolean;
  rfpRequestRows: number;
  cvOrFound: boolean;
  migrated2026Stats: {
    total: number;
    activeMigrated: number;
    migratedToLive: number;
    closedInOldDb: number;
    cancelled: number;
  };
  masterAccountKeysCount: number;
  years: ArchiveYearDiscovery[];
  inspectedAt: string;
}

export interface ArchivePreviewSampleRow {
  legacyRow: string;
  status: string;
  accountNo: string;
  accntId: string;
  year: string;
  month: string;
  txType: string;
  biller: string;
  site: string;
  developer: string;
  amount: string;
  rfpNo: string;
  rfpAmount: string;
  cvNumber: string;
  cvDate: string;
  sourceOrigin: string;
  recordKey: string;
}

export interface ArchiveYearPreview {
  year: string;
  tabName: string;
  rowCount: number;
  totalAmount: number;
  totalRfpAmount: number;
  matchedAccntIdCount: number;
  monthlyTotals: Record<string, number>;
  sourceCounts: {
    database: number;
    rfp: number;
    databaseGap: number;
    promotedToLive: number;
    closedInOldDb: number;
  };
  existingArchiveEntry: ArchiveManifestEntry | null;
  sampleRows: ArchivePreviewSampleRow[];
}

export interface ArchiveYearCommitResult {
  committed: boolean;
  year: string;
  tabName: string;
  rowCount: number;
  totalAmount: number;
  totalRfpAmount: number;
  matchedAccntIdCount: number;
  sourceCounts: {
    database: number;
    rfp: number;
    databaseGap: number;
    promotedToLive: number;
    closedInOldDb: number;
  };
  manifestEntry: ArchiveManifestEntry;
  auditWarning?: string;
}

export interface ArchiveFieldDiff {
  field: string;
  before: string;
  after: string;
}

export interface ArchiveDeltaItem {
  recordKey: string;
  rowIndex?: number;
  accountNo: string;
  accntId?: string;
  month: string;
  developer?: string;
  biller?: string;
  rfpNo: string;
  amount: string;
  cvNumber?: string;
  status: string;
  sourceOrigin?: string;
  diffs?: ArchiveFieldDiff[];
}

export interface ArchiveChangeCheckResult {
  year: string;
  tabName: string;
  archiveExists: boolean;
  existingCount: number;
  freshCount: number;
  addedCount: number;
  modifiedCount: number;
  statusUpdatesCount: number;
  removedInSourceCount: number;
  unchangedCount: number;
  addedPreview: ArchiveDeltaItem[];
  modifiedPreview: ArchiveDeltaItem[];
  statusUpdatesPreview: ArchiveDeltaItem[];
  removedInSourcePreview: ArchiveDeltaItem[];
  checkedAt: string;
}

export interface ArchiveApplyDeltaResult {
  applied: boolean;
  year: string;
  tabName: string;
  addedCount: number;
  modifiedCount: number;
  statusUpdatesCount: number;
  unchangedCount: number;
  removedInSourceCount: number;
  finalRowCount: number;
  manifestEntry: ArchiveManifestEntry;
  auditWarning?: string;
}

export interface ArchiveCloseoutAuditResult {
  year: string;
  alreadyClosedOut: boolean;
  existingArchiveCount: number;
  totalSource2026Count: number;
  promotedToLiveCount: number;
  unmigratedPendingSweepCount: number;
  promotedRefAddedCount: number;
  modifiedPendingCount: number;
  alreadyUpToDateCount: number;
  samplePendingSweep: ArchiveDeltaItem[];
  auditedAt: string;
}

export interface ArchiveCloseoutExecuteResult {
  closedOut: boolean;
  year: string;
  tabName: string;
  sweptRowsCount: number;
  sweptUnmigratedCount: number;
  updatedCount: number;
  finalRowCount: number;
  manifestEntry: ArchiveManifestEntry;
  auditWarning?: string;
}

export interface ArchivedBillRecord extends MigratedBillRecord {
  accntId: string;
  sourceOrigin: string;
  recordKey: string;
  contentHash: string;
  lastSyncedAt: string;
  archiveTabName: string;
}
