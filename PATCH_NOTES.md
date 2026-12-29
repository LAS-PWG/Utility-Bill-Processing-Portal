# Patch Notes — Utility Bills Processing Portal

All notable changes to the Utility Bills Processing Portal are documented here.

---

## Planned Roadmap (3 Remaining Tracked Features)

1. **Phase 2C — Post-2026 Cutover Cleanup & Internal Outbound Retirement *(Pending — Phase 2A Executed Live & Phase 2B Running in Parallel as of `2026-12-21`)***
   - **Phase 2A *(Completed Live `2026-12-21` on `Code.gs v2.16.1`)*:** `For_Process` blank rows trimmed (Row 1 `=QUERY` + 500-row buffer intact), `SOA` backfilled across all 478 rows (`0` blank Payees, `Payee` / `Site` / `Is One-Off` cols live), `RFP_Request` slimmed to 18 pure-data zero-formula columns, `Online_Payment` slimmed to 18 columns (20 `Channel / Source Fund` values merged into `Source Fund`), and One-Off account support live. Pre-slim backup preserved (`Utility Bill V2027 - Backup 2026Dec22 Pre Slimdown`).
   - **Phase 2B *(Live in Parallel `2026-12-21`)*:** External Outbound (`1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA!Request_Status_Feed`, 14 cols) populated & auto-syncing alongside Internal Outbound (`PRF_Outbound_Feed`, 26 cols) until the Submission System formula switches over, at which point Internal Outbound can be toggled OFF in Admin Console.
   - **Phase 2C *(Pending Implementation — Post-2026 Cutover)*:** Seal `Archive_2026`, detach `Migrated_Bills_2026` from daily reads, delete retired Internal `PRF_Outbound_Feed`, and remove the 5 monitored temporary migration/cutover/backfill tools.

2. **Phase 3+ Remaining Portal Modules — Meter Reading Validation & Tariff Computation *(Planned — Normal Priority)***
   - **Meter Reading Validation (`meter_validation`):** Validate current vs. previous meter readings, flag abnormal consumption spikes or missing readings against historical baselines, and cross-check billed kWh / cubic meters.
   - **Tariff & Rate Computation (`tariff_computation`):** Calculate expected charges from provider tariff schedules and `LUT_Accnts!Modifier` service rates to highlight billing variances before SOA approval.

3. **Tier 3A — Buffered / Deferred Activity Log Queue (`Code.gs`, Optional Future Optimization — Planned)**
   - **Goal:** Shave the remaining ~0.35–0.65s per write caused by opening the separate `Audit_Change_Log` spreadsheet (`AUDIT_LOG_SPREADSHEET_ID`) synchronously on every mutation.
   - **Design:** Buffer audit rows in `PropertiesService` (~15 ms), batch-flush via a 1-minute time-driven trigger (with automatic direct-write fallback for bulk migrations or queue > 50 entries), and auto-flush inside `listAuditLogs` so admins opening Change Log / Safe Revert always see 100% up-to-date history.

*(Optional Future Packaging Note — Verified `2026-12-23`: The portal can be packaged as a lightweight ~6–10 MB Windows `.exe` via **Tauri v2** + GitHub Actions `windows-latest`, including a **Live-URL mode** pointing to GitHub Pages so the `.exe` stays auto-updated without re-distributing binaries. Removed experimental scaffold to keep the repo lean while continuing with the Web / PWA app.)*

*(Completed in `v1.27.0` / `Code.gs v2.17.0`: Former Plan #1 — **Parallel-User Concurrency Protection — SOA Intake & RFP Creation** — Layer 1 atomic `ScriptLock` uniqueness guards + Layer 2 zero-sheet-write `CacheService` soft-locks with live `In use by [User]` / `Printing` badges and `Concurrency · Force Unlock` RBAC mod.)*

*(Completed in `v1.22.0`: Former Plan #2 — **Online Payment Desk (3-Tab Inside Fork + Admin-Managed Per-PIC No-Login Links + `GL_Tracker` Timeline & Stage Aging + Non-Destructive PRF Schedule Import)** — `PRF_Outbound_Feed` intentionally kept active in parallel until `PRF Schedule` retires naturally.)*

*(Completed in `v1.12.0`: Former Plan #1 — **Operations Overview KPI Dashboard, Pipeline Aging (SOA / Online Pay / RFP) & Live TopBar Queue Badges** — zero `Code.gs` changes, reusing the cached `BillingWorkspaceSnapshot` and strictly honoring all 28 granular RBAC permissions.)*

*(Completed in `v1.10.0`: Former Plan #3 — **PRF Online Payment Bidirectional Compatibility Adapter (`PRF_Outbound_Feed`, `Online_Replenishment`, Inbound Read-Only Sync, Latest Attachment Review, Multi-Month Consolidation & 2-Level RFP Verification)** — keeping `PRF Schedule` (`1M321Iz...`) strictly untouched/read-only.)*
*(Completed in `v1.9.0`: Former Plan #2 — **Account Management (`LUT_Accnts`, `LUT_AccntUsage`, `LUT_AccntStatus`) & Biller Management (`LUT_Billers`)** — effective-dated master registries with permanent `AccntID`, unified cross-account history linking, adaptive billing cadence, and 4-stage migration wizard from `POWER WATER BILLS`.)*
*(Completed in `v1.8.4`: Former Plan #2 — **Pull Migrated Bills History (`Migrated_Bills_2025`)** — 4,941 flat historical rows committed live from `POWER WATER BILLS` and active in Reports & Ledgers.)*

## Monitored Temporary / Non-Primary Code Registry (7 Active Items — Tracked for Future Removal)

These non-primary-flow migration & cutover tools are intentionally kept for now and tracked here for clean removal once 2026 cutover is complete:

1. **Account & Biller Migration Wizard (`LUT_*`):** `src/components/AccountMigrationPanel.tsx` + `billingService.ts` account migration methods + `Code.gs` (`inspectAccountMigration_`, `stageAccountMigration_`, `commitAccountMigration_`, `clearAccountMigrationStage_`).
2. **2026 Cutover Transitory Workbench (`_Transitory_*` & `Migrated_Bills_2026`):** `src/components/TransitoryCutoverWorkbench.tsx` + TopBar `2026 Cutover` route + `billingService.ts` transitory methods + `Code.gs` (`readTransitorySandbox_`, `stageTransitorySandbox_`, `clearTransitorySandbox_`, `promoteTransitoryToLive_`, `rollbackPromotedMigrated_`).
3. **Pre-Cutover Formula-Safe Operational Test Data Wipe (`WIPE TEST DATA`):** `billingService.ts` + `Code.gs` (`wipeOperationalTestDataSafe_`).
4. **Temporary Backfill Online RFPs & Stacked Online Tool (`Backfill Online RFPs` / `Backfill Stacked`):** `src/services/onlinePaymentBackfillService.ts` + `src/components/OnlinePaymentRfpBackfillModal.tsx` + toolbar buttons in `src/components/RfpDisbursementWorkbench.tsx`, `src/components/SoaDirectoryView.tsx`, & `src/components/OnlinePaymentWorkbench.tsx`.
5. **Temporary Pending CV/OR Advance RFP Check & Migration Tool (`Advance RFPs` button next to Backfill Online RFPs):** `src/services/advanceRfpMigrationService.ts` + `src/components/PendingAdvanceRfpModal.tsx` + toolbar button & modal wiring in `src/components/RfpDisbursementWorkbench.tsx`.
6. **Temporary Force Selected RFP to Advance / Zero Bill Tool (`Force ADV / Zero Bill [TEMP]` button, row checkboxes & dedicated RBAC mod `rfp_force_adv_zero`):** `src/components/ForceRfpAdvOrZeroModal.tsx` + `buildPendingAdvanceCandidatesFromGroups` / `forceRfpsToZeroBill` in `src/services/advanceRfpMigrationService.ts` + checkbox selection & action bar in `src/components/RfpDisbursementWorkbench.tsx` + temporary `ModuleKey.RfpForceAdvZero` (`rfp_force_adv_zero`) wiring in `src/types/portal.ts`, `src/config/modules.ts`, `src/App.tsx`, `src/experimental/types.ts`, `src/experimental/ExperimentalPortalShell.tsx`, and `src/components/OperationsOverview.tsx`.
7. **Duplicate Lockfile (`bun.lock`):** Kept alongside `package-lock.json` for AI Studio compatibility; remove once confirmed unneeded.

*(Removed in `v1.21.0`: Former Monitored Item #4 — `src/components/TempAdvanceAuditModal.tsx` and the temporary `Check Previous Advances [TEMP]` button & modal wiring in `src/components/SoaDirectoryView.tsx`.)*
*(Removed in `v1.18.0`: Former Monitored Item #1 — `src/components/LegacyMigrationPanel.tsx` retired in favor of `HistoricalArchiveMigrationPanel.tsx`; `Migrated_Bills_2026` sheet reads remain active until 2026 cutover closes.)*
*(Removed in `v1.10.0`: Former Monitored Item #5 — temporary `opsInspectPrfWorkbook` / `inspectPrfTaggingWorkbook_` read-only schema analyzer removed from `Code.gs v2.9.0`.)*

### Verified Live Sheet Formula (`PRF Schedule!IR_RFPReq!A1` — Active `2026-12-13`)
- Connected live with zero `#N/A` errors; `PRF Schedule` (`1M321Iz...`) intentionally remains live & strictly read-only from the Portal because separate teammates execute online payments and tag replenishments there *(future improvement: optional Portal RBAC migration for Online Payer & Replenishment Tagger roles)*. After closing out the old 2026 DB, remove the first `IMPORTRANGE` to cut over solely to `Utility Bill V2027!PRF_Outbound_Feed!A:Z`:
  ```excel
  =LET(
    allData, VSTACK(
      IMPORTRANGE("1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc", "RFP_Request!A1:Z"),
      IMPORTRANGE("1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc", "PRF_Outbound_Feed!A2:Z")
    ),
    FILTER(allData, INDEX(allData, 0, 1) <> "")
  )
  ```

---

## v1.29.5 — 2026-12-28 *(No `Code.gs` Changes — Historical Stacked / Consolidated Online Payment Backfill)*

### What Changed
1. **Stacked / Consolidated Online Payment Backfill Scanner & Batch Applier (`src/services/onlinePaymentBackfillService.ts`, `src/types/billing.ts`, `src/services/billingService.ts`):**
   - Added `scanStackedOnlineBackfillCandidates(snapshot)` and `applyStackedOnlineBackfill(...)` to scan historical `Online_Payment` rows across primary and equivalent/alt account numbers (`accountEquivalenceMap`) and detect three backfill cases:
     - **High Confidence — `CoveredPeriods` Match (`covered_periods_untagged`, auto-selected):** Older unpaid/queued `Online_Payment` row whose `(month, year)` is explicitly listed in a newer paid/RFP/liquidated parent row's `CoveredPeriods`.
     - **High Confidence — Consolidated Upgrade (`legacy_consolidated_upgrade`, auto-selected):** Older row already tagged legacy `"Consolidated into ..."` or `"Paid Online (Consolidated into ...)"` whose status lags behind its parent's current tier (`Paid Online` / `RFP Created` / `Paid & Liquidated`) or is missing blank `Payment Date`, `Source Fund`, `Payment Ref / OR`, or `Paid By`.
     - **Manual Review — Older Pending Under Paid Latest (`older_pending_under_paid_latest`, unchecked by default):** Older unpaid/queued row sitting under a newer paid parent where `CoveredPeriods` was never recorded, complete with Arrear/Paid match diagnostics (`Arrear Match`, `Paid Match`, `Has Arrear`) and a 1-click **`+ Arrear Matched`** selector.
   - Added `sourceFund` and `coveredPeriods` support to `OnlinePaymentOverride` & `buildOnlinePaymentPatchRecord` so batch writes can fill blank `Source Fund` on child rows and optionally sync missing months onto the parent row's `CoveredPeriods` column.
   - **Zero Double-Counting Guarantee:** Never writes `Actual Amount Paid`, `Transaction Fee`, or `Transfer Fee` on consolidated older child rows, and never consolidates any row that has its own direct active RFP. Uses existing `opsBatchUpdateRows` in 75-row chunks with `SOA ID` concurrency guard and `Audit_Change_Log` logging — **zero `Code.gs` changes required**.
2. **2-Tab Backfill Modal & Online Pay Quick Launcher (`src/components/OnlinePaymentRfpBackfillModal.tsx`, `src/components/OnlinePaymentWorkbench.tsx`):**
   - Added a **`Stacked / Consolidated Online`** tab alongside the existing **`RFP Payment Details`** tab inside `OnlinePaymentRfpBackfillModal` (auto-focuses the Stacked tab when RFP Details has 0 candidates and Stacked has > 0).
   - Added a **`Backfill Stacked`** button right in **Online Pay** (`OnlinePaymentWorkbench.tsx`) opening directly to the Stacked tab, in addition to the existing **`Backfill Online RFPs`** buttons in **SOA Directory** and **RFP & CV Releasing**.
   - Automatically triggers a silent `PRF_Outbound_Feed` / `Request_Status_Feed` refresh after applying a backfill so downstream trackers update immediately.

---

## v1.29.4 — 2026-12-28 *(`Code.gs v2.17.8` — Whole-Stack Multi-Month Paid Online Tagging & Lifecycle Propagation)*

### Root Causes Fixed
1. **Older Stacked Months Not Tagged as Paid (`OnlinePaymentDeskApp.tsx`):** When marking a multi-month stacked account Paid Online with consolidation enabled, the latest month received `Paid Online` while older stacked months were written as `Consolidated into <Month Year>` (without `Paid Online`), and filtering by `Developer` before stacking could split older rows away from their account's latest SOA entry.
2. **Downstream Modules Treated Consolidated Older Months as Unpaid / `Queued Online` (`billingService.ts`, `SoaDirectoryView.tsx`, `SoaLifecycleModal.tsx`, `dataIntegrityService.ts`):** Because `isOnlinePaymentRecordPaid()` intentionally excluded `consolidated into` rows to prevent double-counting in `For RFP` / Liquidation RFPs / KPI totals, older stacked SOAs remained `Queued Online` in `SOA Directory`, showed as `unpaid_soa` in Bill Intake, never inherited `RFP Created` / `Paid & Liquidated` / `RFP Number` / `CV Number` in `Online_Payment`, `SoaLifecycleModal`, or External Outbound `Request_Status_Feed`, and were flagged unpaid in Data Integrity scans.
3. **Standalone Desk Audit Log Bug (`Code.gs`):** `deskMarkPaidOnline` looped over `batchRes.items` instead of `batchRes._auditItems`, silently skipping audit log entries for standalone Online Payment Desk Mark Paid writes.

### What Changed
1. **Whole-Stack Grouping & Tagging (`src/online-desk/OnlinePaymentDeskApp.tsx`, `src/utils/onlineMultiMonth.ts`):**
   - Consolidates all queued `Online_Payment` stacks *before* applying Developer/Search filters and groups across equivalent/renamed account numbers (`accountAltMap` / `LUT_Accnts`).
   - Maps every row in each stack (`entry.allRows`) in `consolidatedEntryByRowIndex` so Mark Paid from any trigger always resolves the full stack.
   - Tags every older stacked row as **`Paid Online (Consolidated into <Month Year>)`** (keeping `Actual Amount Paid` blank so `For RFP` / RFP / KPI peso totals never double-count) and patches `cells.Status` & `cells.CoveredPeriods` optimistically.
2. **Full Portal & Outbound Propagation (`src/services/billingService.ts`, `src/components/SoaDirectoryView.tsx`, `src/components/SoaLifecycleModal.tsx`, `src/services/dataIntegrityService.ts`):**
   - Added `isConsolidatedOnlinePaymentStatus`, `isOnlinePaymentRecordPaidOrConsolidated`, `parseConsolidatedTargetPeriod`, `parseCoveredPeriodsList`, and `findConsolidatedSiblingOnlineRows`.
   - Online Liquidation RFP creation (`createRfpBatch`), CV release (`releaseOnlineLiquidationCv`), and RFP cancellation (`cancelRfpBatch` / `previewCancelRfpImpact`) now automatically propagate **`RFP Created (Consolidated into ...)`**, **`Paid & Liquidated (Consolidated into ...)`**, and **`Paid Online (Consolidated into ...)`** across all stacked sibling rows in `Online_Payment` and in-memory snapshots.
   - `fetchBillingWorkspaceSnapshot`, `SoaDirectoryView`, `SoaLifecycleModal`, `inspectAccountPriorMonths`, `dataIntegrityService`, and `buildExternalOutboundFeedPayload` now recognize both legacy `Consolidated into <Month Year>` and new `Paid Online (Consolidated into ...)` rows (plus parent `CoveredPeriods`) as Paid Online and inherit the parent latest SOA's RFP / CV / `Paid & Liquidated` status without double-counting amounts.
3. **Apps Script Fix (`scripts/google-apps-script/Code.gs v2.17.8`):**
   - Fixed `deskMarkPaidOnline` to read `batchRes._auditItems || batchRes.items || []` so standalone Online Desk Mark Paid writes audit entries for every updated row in the stack.
   - **Deployment Note:** All Main Portal, Built-In Online Desk, and Standalone Online Desk tagging/propagation fixes work immediately on the frontend; republish `Code.gs v2.17.8` as a New Version to enable the standalone `deskMarkPaidOnline` Change Log audit fix (and `v2.17.7` standalone Alt Account Number search if not yet published).

---

## v1.29.3 — 2026-12-27 *(`Code.gs v2.17.7` — Portal-Wide Alt Account Number / CAN & Linked Account Search)*

### Root Cause
- Operational rows (`For_Process`, `SOA`, `Online_Payment`, `RFP_Request`, `CV_OR`, `Migrated_Bills_2026`) store only the primary `AccountNo`, whereas `AccountNoAlt` (CAN) lives on `LUT_Accnts`. Previously only `Accounts & Billers`, `CV Report`, and `HART Report` checked `AccountNoAlt`, so typing an Alt Account Number in Bill Intake, SOA Directory, Online Pay, RFP & CV Releasing, Account Ledger, Online Report, Integrity Checker, or Online Payment Desk returned no results.

### What Changed
1. **O(1) `WeakMap`-Cached Alt-Account Search Index (`src/services/billingService.ts`):**
   - Added `normalizeAccountSearchDigits`, `getAccountSearchText`, `matchesAccountAwareQuery`, `matchesAccountAwareTokens`, `matchesAccountAltMap`, and `expandQueryWithEquivalentAccounts`.
   - Builds a per-snapshot index once (`< 1 ms`) linking every account's `AccntID`, primary `AccountNo`, `AccountNoAlt` (CAN), historical/linked account numbers (`linkedAccountNos`, `previousAccountNos`, `snapshots[].accountNoAlt`), and punctuation-stripped compact forms (`1234-5678` ↔ `12345678`).
2. **Portal-Wide Search Integration (18 Views & Modals):**
   - **Workbenches & Modals:** `SoaProcessingWorkbench` (For Process, Duplicates, Encoded SOA), `SoaDirectoryView`, `OnlinePaymentWorkbench` (left & right panes), `ContestedSoaPanel`, `DeferredSoaPanel`, `RfpDisbursementWorkbench` (Create RFP From SOA & From Online, Active RFPs, Cancelled RFPs, OR Register), `RfpEditModal`, `RfpTransferModal`, `AccountsBillersView` (punctuation-insensitive enhancement), `TransitoryCutoverWorkbench`.
   - **Reports & Audit / Governance:** `ReportsView` (Account Ledger directory + Enter-key exact match), `OnlineReportPanel`, `CvReportPanel`, `HartReportPanel`, `HistoricalArchiveView`, `DataIntegrityModal` (all 8 integrity tabs), `OnlinePaymentRfpBackfillModal`, `PendingAdvanceRfpModal`, `ChangeLogView` (Activity Log), and `ApprovalsView`.
   - **Online Payment Desk (Built-In & Standalone):** Added `accountAltMap` to `OnlineDeskWorkspaceData` (`src/types/billing.ts`), parsed `LUT_Accnts` in `src/services/onlineDeskService.ts` (loaded immediately in Built-In Portal Desk via `opsReadMultiple`), wired all 3 desk tabs (`To Pay`, `For RFP`, `Liquidation & GL`) in `src/online-desk/OnlinePaymentDeskApp.tsx`, and added `'LUT_Accnts'` to `deskReadWorkspace` in `scripts/google-apps-script/Code.gs` (`v2.17.7`) for Standalone `/online-desk`.
   - **Deployment Note:** All Main Portal views and Built-In Online Payment Desk work immediately with zero Apps Script deployment. Republish `Code.gs v2.17.7` as a New Version only if Standalone `/online-desk` links also need Alt Account Number search.

---

## v1.29.2 — 2026-12-27 *(`Code.gs v2.17.6` — Outbound 1 Final Sync & Global Update-Only Freeze Mode)*

### Added — Server-Authoritative Outbound Update-Only Cutover Lock (`Code.gs`, `billing.ts`, `billingService.ts`, `dataIntegrityService.ts`, `DataIntegrityModal.tsx`, `Phase2SchemaOutboundPanel.tsx`)
- **Global Server-Side Freeze Lock (`Code.gs v2.17.6` — `UBPP_OUTBOUND_FREEZE_STATE_V1`):** Stored in `PropertiesService.getScriptProperties()` so once triggered, **every user, browser, auto-sync, and manual sync** obeys Update-Only mode across both **External Outbound (`Request_Status_Feed`)** and **Internal Outbound (`PRF_Outbound_Feed`)** independently or together.
- **Atomic `1 Final Sync & Stop Adding New SOAs` (`finalSyncAndFreeze: true`):** Runs **1 final full sync** (appending all current SOAs/RFPs/Online Payments up to that moment) and immediately persists `frozen: true` (`frozenAt`, `frozenBy`, `frozenRowCount`) inside the same `ScriptLock` transaction.
- **2-Pass In-Place Update-Only Matching (`syncExternalOutboundFeed_` & `syncPrfOutboundFeed_`):** Once frozen, brand-new SOAs created after the final sync are **never appended** (reported as `skippedNewCount`), while all existing rows from the final sync continue receiving live in-place updates — including fallback matching by `Request ID` or `(Helper + Transaction Type)` (or `Helper` on `PRF_Outbound_Feed`) so existing frozen rows update in place even when an RFP is cancelled, re-created with a new RFP number, or newly assigned.
- **Admin Controls & Unlock (`opsSetOutboundFreeze` + `Phase2SchemaOutboundPanel.tsx`):** Added live **`Update-Only`** badges, lock metadata (`Locked by ... on ... · N rows`), per-feed and combined **`1 Final Sync & Stop New SOAs`** buttons, **`Sync Updates Only Now`**, and confirmation-guarded **`Unlock (Allow New SOAs)`** (Administrator only, logged to `Audit_Change_Log`).
- **Freeze-Aware Outbound Integrity Checker (`dataIntegrityService.ts`, `DataIntegrityModal.tsx`):** `opsReadExternalOutbound` now returns `freezeState`. When frozen, the Data Integrity Checker **Outbound Feed** tab displays an **Update-Only Lock Active** banner and counts post-freeze SOAs under **`New SOAs Skipped (Locked)`** instead of flagging them as `missing_from_outbound` errors, while still auditing every existing frozen row for stale status, false `"Paid"`, wrong Month/Year, RFP/CV drift, duplicates, and ghost rows.

---

## v1.29.1 — 2026-12-26 *(`Code.gs v2.17.5` — Deferred SOAs, Per-SOA Lifecycle Timeline, Outbound Status Checker & High-Readability Dark Mode)*

### Added & Improved
- **Deferred SOA Hold (`DeferredSoaPanel.tsx`, `online_defer_override` 52nd RBAC mod):** Allows deferring unpaid Online Payment SOAs to the next billing cycle while holding them out of active payment/RFP queues until resumed or overridden.
- **Per-SOA Lifecycle Timeline Modal (`SoaLifecycleModal.tsx`):** Full chronological lifecycle view per SOA across Intake, Online Pay, RFP, CV, and OR stages.
- **On-Demand Outbound Status Checker (`opsReadExternalOutbound`, `DataIntegrityModal.tsx` Outbound Feed tab):** Single-RPC audit comparing `Request_Status_Feed` against live portal records for wrong Month/Year, false `"Paid"`, ghost rows, duplicates, and missing entries with 1-click sync repair.
- **High-Readability Dark Mode (`index.css`, `warmTheme.css`, `experimental.css`):** Centralized `--dm-*` dark-mode token architecture improving contrast across Classic, Warm Studio, and Experimental UI v2.

---

## v1.28.6 — 2026-12-25 *(Frontend Only — `Code.gs v2.17.4` Unchanged)*

### Added — Dedicated RBAC Permission for Temporary `Force ADV / Zero Bill [TEMP]` Tool (`portal.ts`, `modules.ts`, `App.tsx`, `ExperimentalPortalShell.tsx`, `RfpDisbursementWorkbench.tsx`, `OperationsOverview.tsx`)
- **51st Granular RBAC Module (`rfp_force_adv_zero`):** Added **`CV & Releases · Force ADV / Zero Bill [TEMP]`** (`ModuleKey.RfpForceAdvZero`) under **`3. RFP & CV`**.
- **Strict Permission Gating:** Replaced the broad RFP/CV edit fallback in `RfpDisbursementWorkbench` with a dedicated `canForceAdvOrZero` prop wired across both the Classic Portal and Experimental UI v2. Only users holding `rfp_force_adv_zero` see the row checkboxes, **`Force ADV / Zero Bill [TEMP]`** toolbar button, and bulk action bar.
- **Safe Default (Administrator Only):** Enabled by default for **Administrator** (inherited automatically without requiring an `AccessLevelDefaults` sheet rewrite) and OFF by default for Sub-Administrator, Supervisor, Processor, and Viewer — grantable per role or per user inside **Admin Console → Role Defaults / User Directory**. Tracked under Monitored Temporary Registry Item #6 for joint removal when the temporary tool is retired.

---

## v1.28.5 — 2026-12-25 *(Frontend Only — `Code.gs v2.17.4` Unchanged)*

### Added — Temporary `Force ADV / Zero Bill` Tool in RFP & CV Releasing (`RfpDisbursementWorkbench.tsx`, `ForceRfpAdvOrZeroModal.tsx`, `advanceRfpMigrationService.ts`, `billingService.ts`)
- **Row Selection & Temporary Action Bar (`RFP & CV Releasing` Tab):** Added checkboxes on active `Pending CV` and `Cheque Released` RFPs (plus select-all visible) alongside a temporary **`Force ADV / Zero Bill [TEMP]`** toolbar button and bulk action bar (**`Force Advance Process`** / **`Force Zero Bill Process`**).
- **Force Advance Payment Process (`movePendingRfpsToAdvanceProcessing`):** Transitions any selected RFP line(s) straight into standard Advance Payment Processing (`Pay Type = ADVANCE`, unique `-ADV` RFP & CV or optional `Keep existing RFP No`, `RFP Status = Paid`, editable per-row Settlement Date, `CV_OR = ADVANCE`, plus linked `Online_Payment` sync to `Paid & Liquidated`).
- **Force Zero Bill Process (`forceRfpsToZeroBill`):** Atomically cancels the selected `RFP_Request` row(s) as `Zero Bill`, updates linked `SOA` rows to `₱0.00` (optional toggle, ON by default) so they auto-close as **`Zero Bill`** and skip all payment/RFP queues, closes any linked `Online_Payment` row as `Cancelled (Zero Bill)` (recognized by `isMovedToChequeStatus`), records `Audit_Change_Log` entries, and silently syncs outbound status feeds.
- **Tracked for Cleanup:** Registered as Item #6 in the Monitored Temporary / Non-Primary Code Registry.

---

## v1.28.4 — 2026-12-25 *(Frontend Only — `Code.gs v2.17.4` Unchanged)*

### Fixed — Bill Intake AI-Read Total Due vs. Computed Total Conflict (`billingService.ts`, `SoaProcessingWorkbench.tsx`)
- **Authoritative Computed `Total Due` on `For_Process` Load (`billingService.ts`):** When parsing `For_Process` rows, `prefillTotalDue` and `prefillAmountBeforeDue` now strictly align with the single-source-of-truth computed formula (`Current − Advance Credit`, excluding positive arrears from both `Total Due` and `Amount Before Due`, while preserving valid Case 1 Early-Pay Discount and Case 2 After-Due Penalty even when a positive arrear was also read by AI). Eliminated the conflicting state where the locked `"Auto-calculated"` `Total Due` field displayed a raw AI-read total that disagreed with `Current Month Charges`, as well as false-positive queue warnings on valid after-due penalty bills.
- **Actionable AI Read vs. Computed Total Reconciliation Banner (`SoaProcessingWorkbench.tsx`):** Preserves the raw AI-read `Total Amount` for verification and displays a live amber reconciliation banner whenever AI-read Total disagrees with Computed Total (showing AI Read, Computed, and Diff) with 1-click resolution buttons: **`Use AI as Current`**, **`+ Add Prior Arrear`** / **`Set Past-Due Penalty`** (when AI > Computed), **`Apply Advance Credit`** / **`Apply Early Discount`** (when AI < Computed), **`Admin Override`** (for authorized roles), and **`Keep Computed (AI Misread)`** — automatically clearing as soon as the difference is explained by prior arrears, credit, discount, penalty, or override. Added a 1-click **`Use AI Total`** helper when `Current Due` is unreadable/blank.
- **Closed Auto-Calc Sync Leaks (`SoaProcessingWorkbench.tsx`, `billingService.ts`):** Fixed `earlyDiscountInput` / `pastDuePenaltyInput` initialization to compute against `Current − Credit` (`baseNet`) instead of raw `Current Due`; synced `Total Due` when editing `On/Before Due Discount`, toggling `Admin Override` OFF, or clicking `Set After Due (+10%)` / `Match Before Due`; and allowed combined Early Discount + After-Due Penalty in `computeSoaMathCheck`.

---

## v1.28.3 — 2026-12-25 *(`Code.gs v2.17.4` — Tier 1 & Tier 2 End-to-End Write Performance Optimizations)*

### Performance — Tier 1 Frontend Optimizations (Zero Risk to Activity Log)
- **Optimistic Snapshot Patching for RFP, CV, OR & Cancel (`billingService.ts`, `RfpDisbursementWorkbench.tsx`):** Added `patchSnapshotAfterCreateRfp`, `patchSnapshotAfterCvRelease`, `patchSnapshotAfterEncodeOr`, and `patchSnapshotAfterCancelRfp` so Create RFP, CV Receiving, OR Encoding, and Cancel RFP update the UI in-memory immediately (~1.4–2.0s faster per click) instead of blocking on a 2nd 6-tab `forceRefresh: true` reload. `syncVersionBaselineSilent()` and background polling continue keeping dual-user views in sync.
- **Instant Save & Print Outbound Sync (`RfpDisbursementWorkbench.tsx`):** Removed the up-to-4s blocking `Promise.race` wait on `autoSyncPrfOutboundFeedSilent` during Save & Print; outbound sync now runs non-blocking with a one-time `afterprint` follow-up so the print preview launches immediately.
- **Batched Multi-Row SOA Intake (`billingService.ts`, `SoaProcessingWorkbench.tsx`):** Added `appendSoaBatchWithAutoAdvance` so encoding a bill together with Prior-Month Arrears and/or a separate Past-Due Penalty sends **1 atomic POST** (`opsBatchAppendRows` / `opsMultiWrite`) instead of sequential per-row round-trips.
- **Online Payment Desk Speedups (`onlineDeskService.ts`, `OnlinePaymentDeskApp.tsx`):** Replaced blocking `loadWorkspace()` reloads after Mark Paid Online, Log GL Status, Tag Replenished, and Revert Replenished with instant local state patching; removed the redundant pre-flight `opsSyncHeaders` POST in `submitPortalMarkPaidOnline`, batched Mark Paid + Add-On Fee SOAs into a single `opsMultiWrite`, and eliminated the duplicate parallel `opsReadOnlineBorrowed` fetch in `fetchPortalOnlineDeskWorkspace`.
- **Trimmed `linkSheets` & Mojibake Cleanup (`billingService.ts`, `onlineDeskService.ts`):** Removed `RFP_Request` and `Online_Payment` from `linkSheets` (neither tab stores a `Link` column post-Phase 2A), avoiding unnecessary `getRichTextValues()` scans on every refresh, and fixed mojibake (`â€”` / `Â·`) in compact `CV_OR` receipt strings and RFP cancellation summaries.

### Performance — Tier 2 Safe `Code.gs` Optimizations (`scripts/google-apps-script/Code.gs v2.17.4`)
- **Single-Row Header Fast-Path (2A):** Passed `headerRowIndex: 1` from operational writes and updated `resolveHeaders_()` to read only Row 1 instead of probing Rows 1–10 when `headerRowOverride` is provided.
- **Auto-Detected Formula-Free `RFP_Request` Fast-Path (2B):** `batchUpdateOperationalRows_()` automatically skips `getFormulas()` on `RFP_Request` whenever legacy formula columns (`Bill Code`, `RFP Code`) are absent (post-Phase 2A schema), while staying 100% formula-preserving if legacy columns still exist.
- **Fast-Path Real-Time Audit Append (2C):** `ensureAuditLogSheet_()` uses direct `getSheetByName('Audit_Change_Log')` and skips redundant Row 1 header verification on live writes (keeping header sync on creation/init), and `appendAuditLogsSafe_()` no longer runs inline lazy pruning during user saves (retention pruning runs on the daily trigger / Admin manual prune). `Audit_Change_Log` remains **100% real-time** for Change Log and Safe Revert.
- **Batch `soa_unique` Guard:** Upgraded `runConcurrencyGuards_()` `soa_unique` to validate all `guard.items` in one pass for batched SOA Intake writes.

---

## v1.28.2 — 2026-12-25 *(Zero `Code.gs` Changes — CV Encoding Keyboard Tab Stops)*

### Improved — Fast 4-Stop Keyboard Tab Order in CV Encoding (`RfpDisbursementWorkbench.tsx`, `NumericDateInput.tsx`)
- **Dedicated Tab Flow:** Opening **CV Receiving** now auto-focuses **`CV Number`** and cycles **`Tab` / `Shift+Tab`** strictly across the 4 primary stops: **`CV Number` → `CV Date` → `Date Received` → `Record CV`** (skipping the close `×` button, optional `Cheque No` / `Cheque Date`, and `Cancel`, which remain clickable with the mouse; `Esc` closes the modal).
- **Instant Date Overwrite & Shorthand Commit (`NumericDateInput.tsx`):** Added `selectOnFocus`, `tabIndex`, `inputRef`, and immediate shorthand date commit on `Tab` so typing a date shorthand (e.g., `1225` or `T`) and pressing `Tab` jumps straight to **`Record CV`** with a clear keyboard focus ring.

---

## v1.27.4 — 2026-12-22 *(Zero `Code.gs` Changes — Temporary Pending CV/OR Advance RFP Check & Migration Tool)*

### Added — Temporary Pending CV / OR Advance RFP Check & Move to Advance Payment Processing (`advanceRfpMigrationService.ts`, `PendingAdvanceRfpModal.tsx`, `RfpDisbursementWorkbench.tsx`)
- **Temporary Toolbar Button (`Advance RFPs`):** Added next to `Backfill Online RFPs` in the **RFP & CV Disbursement** header with a live badge showing how many active Pending CV or Pending OR (`Cheque Released`) RFP rows contain `ADV` or `advance`.
- **Smart Pending CV & OR Scanner (`scanPendingAdvanceRfpCandidates`):** Inspects every active `Pending CV` and `Cheque Released` (pending OR) RFP row across `RFP No`, `Pay Type`, `Transaction Type`, `CV No`, `RFP Status`, `Category`, `Remarks`, and `Request ID` with matched-field pills, search, stage/match filters, and a **`Verify: Advance Deposit?`** guardrail badge (auto-unchecked by default) for rows matching only `Transaction Type = Advance Payment` with a regular non-ADV RFP No so cash/cheque advance deposits are not accidentally closed.
- **One-Click Move to Advance Payment Processing (`movePendingRfpsToAdvanceProcessing`):** Atomically updates selected `RFP_Request` rows via `opsMultiWrite` (`Pay Type = ADVANCE`, unique `YYYY-MM-NNNNNNN-ADV` RFP No & `CV-YYYY-MM-NNNNNNN-ADV` CV No — or optional **`Keep existing RFP No`** toggle, `RFP Status = Paid`, `CV Date` / `Date Received` / `Payment Date` set to each row's editable Settlement Date defaulting to SOA Due Date → RFP Due Date → RFP Date → Today), appends matching `Receipt Type = ADVANCE` rows to `CV_OR`, syncs any linked `Online_Payment` row to `Paid & Liquidated`, records `Audit_Change_Log` entries, refreshes the workspace, and triggers silent `PRF_Outbound_Feed` & External `Request_Status_Feed` auto-sync.
- **Tracked for Cleanup:** Registered as Item #5 in the Monitored Temporary / Non-Primary Code Registry (`PATCH_NOTES.md`, `antigravity-sync.json`).

---

## v1.27.3 — 2026-12-22 *(`Code.gs v2.17.3` — Composite `(Developer + RFP No)` Uniqueness)*

### Changed — Per-Developer RFP Number Uniqueness Across Backend Guards, Grouping, Print, Reports & Approvals (`Code.gs v2.17.3`, `billingService.ts`, `concurrencyService.ts`, `approvalService.ts`, `RfpDisbursementWorkbench.tsx`, `RfpTransferModal.tsx`, `RfpEditModal.tsx`, `RfpPrintableModal.tsx`, `ReportsView.tsx`, `OnlineReportPanel.tsx`, `onlinePaymentBackfillService.ts`)
- **Rule Update:** RFP numbers may now repeat across **different Developers**, while remaining strictly unique within the **same Developer** (`Developer + RFP No` composite identity).
- **Server-Side Layer 1 Concurrency Guard (`Code.gs v2.17.3`):** Updated `runConcurrencyGuards_()` (`rfp_unique`) to index active `RFP_Request` rows by `Developer + RFP No` and reject duplicates strictly within the same Developer (passing `developer` in `ConcurrencyGuardSpec` from `createRfpBatch` & `addSoasToExistingRfp`).
- **Batch Grouping, `CV_OR` Joins & Services (`billingService.ts`, `approvalService.ts`, `onlinePaymentBackfillService.ts`):** Added `buildRfpCompositeKey(developer, rfpNo)` / `isSameRfpIdentity()`; updated `rfpGroupMap`, `cvOrByRfpNo` (with developer-less legacy fallback), `rfpAccountCountByRfpNo`, `patchSnapshotAfterAutoAdvance`, `cancelAndTransferRfpBatch`, and all 5 RFP approval actions (`RFP_EDIT_DATA`, `RFP_ADD_SOA`, `RFP_REMOVE_SOA`, `RFP_CANCEL`, `RFP_TRANSFER`) to resolve batches strictly by `(Developer + RFP No)`.
- **UI & Print / Reports (`RfpDisbursementWorkbench.tsx`, `RfpTransferModal.tsx`, `RfpEditModal.tsx`, `RfpPrintableModal.tsx`, `ReportsView.tsx`, `OnlineReportPanel.tsx`):** Scoped duplicate RFP checks, inline duplicate badges/messages, post-create & post-transfer Print Window lookups, saved per-entry print format maps, `-REMOVED` SOA history, `CV_OR` ledger pre-indexes, and Online Report sibling fee matching to `(Developer + RFP No)`.

---

## v1.27.2 — 2026-12-22 *(`Code.gs v2.17.2` — Automatic Background Queue Refresh for Parallel Users)*

### Added — Zero-Sheet-Read Data Version Polling & Silent Background Queue Sync (`Code.gs v2.17.2`, `concurrencyService.ts`, `SoaProcessingWorkbench.tsx`, `RfpDisbursementWorkbench.tsx`)
- **Server-Side `ScriptCache` Data Revision Stamps (`Code.gs v2.17.2`):** Added `readOperationalDataVersions_()` and `bumpOperationalDataVersion_()` keyed in `ScriptCache` (`ubpp_data_rev_v1`, 6-hour TTL) tracking lightweight integer counters (`soa`, `onlinePayment`, `rfp`, `updatedAt`). Automatically bumped inside `invalidateCachedTabPayload_()` on every write to `SOA`, `Online_Payment`, `RFP_Request`, or `CV_OR` (including Online Desk `deskMarkPaidOnline` and `auditRevertLog`), and piggybacked onto `opsLockList`, `opsLockAcquire`, `opsLockRelease`, and `opsLockForceRelease` with **zero Google Sheets reads when nothing changed**.
- **Client Version Polling (`concurrencyService.ts`):** Added `OperationalDataVersions`, `fetchSoftLocksWithVersions()`, and `hasDataVersionAdvanced()` (backward-compatible with older `Code.gs` versions).
- **SOA Intake Auto-Refresh (`SoaProcessingWorkbench.tsx`):** Existing 30-second soft-lock poll (plus immediate re-check on browser tab return via `visibilitychange`) silently refreshes the workspace snapshot whenever another user writes to `SOA` or `RFP_Request`. Preserves active form input in `manual` mode or on an unencoded `For_Process` bill; if the open `For_Process` item was just encoded by another user, cleanly advances to the next pending item and shows a non-blocking toast notice.
- **Create RFP Auto-Refresh (`RfpDisbursementWorkbench.tsx`):** Polls `soa`, `onlinePayment`, and `rfp` revisions every 30s and on tab return; silently updates **From SOA**, **From Online Payment**, and active RFP lists without spinner flicker. Preserves all still-valid `selectedLines` in progress while automatically removing any selected line just added to an RFP by another user (with a clear toast naming the removed account(s)).

---

## v1.27.1 — 2026-12-22 *(`Code.gs v2.17.1` — Dead Code & Documentation Declutter)*

### Cleaned Up — Orphaned Dead Code, Legacy OAuth Scraps & Documentation Sync (`Code.gs v2.17.1`, `billingService.ts`, `sheetsDatabase.ts`, `types/billing.ts`, `README.md`, `scripts/google-apps-script/README.md`)
- **Removed ~1,130 Lines of Orphaned Legacy 2026 Migration Code:** Deleted dead `opsInspectLegacySource`, `opsRunLegacyMigrationDryRun`, `opsCommitLegacyMigration`, `opsClearMigratedArchive` handlers and standalone runners in `Code.gs` (replaced by `HistoricalArchiveMigrationPanel` in `v1.18.0`; kept shared low-level helpers), removed unused client wrappers (`inspectLegacyMigrationSource`, `runLegacyMigrationDryRun`, `commitLegacyMigration`, `clearMigratedArchiveSafe`) in `billingService.ts`, and removed 6 unused `LegacyMigration*` / `ClearMigratedArchiveResult` types in `types/billing.ts` (preserving `LegacyFeeAllocationMode`). Fixed `doGet` status version string in `Code.gs` (`2.16.1` → `2.17.1` with `supportsConcurrencyGuards` & `supportsSoftLocks`).
- **Removed Unreachable Google Sheets OAuth Fallback Code (`billingService.ts`):** Deleted dead `sheetsOAuthFetch()`, `getAccessToken()`, `SHEETS_API_BASE`, `indexToColumnLetter()`, `buildRowValuesFromHeaders()`, and 5 unreachable `google_oauth` fallback write branches left over after `apps_script` became the sole mode in `v1.13.0`.
- **Removed Uncalled Service Exports:** Deleted unused `generateNextRfpNumber` and `subscribeBillingSnapshot` from `billingService.ts`, plus unused `inspectOperationalSpreadsheetViaAppsScript`, `inspectOperationalSpreadsheet`, and `OperationalSpreadsheetAnalysis` interfaces from `sheetsDatabase.ts`.
- **Refreshed Documentation & Sync Manifests:** Rewrote outdated `README.md` and `scripts/google-apps-script/README.md` for `v1.27.1` / `Code.gs v2.17.1` (7 workbooks), added the missing `v1.27.0` changelog section below, and synced `ANTIGRAVITY_SYNC.md` and `antigravity-sync.json`.

---

## v1.27.0 — 2026-12-22 *(`Code.gs v2.17.0` — Parallel-User Concurrency Protection & Online Desk Tab 3 Safeguards)*

### Added — 2-Layer Parallel-User Concurrency Protection (`concurrencyService.ts`, `Code.gs v2.17.0`, `SoaProcessingWorkbench.tsx`, `RfpDisbursementWorkbench.tsx`, `billingService.ts`, `modules.ts`, `portal.ts`)
- **Layer 1 (Server-Side `ScriptLock` Hard Uniqueness Guards):** `runConcurrencyGuards_()` runs atomically inside `ScriptLock` before writes on `opsAppendRow`, `opsBatchAppendRows`, and `opsMultiWrite` — rejecting duplicate active `SOA` rows (`SOA ID` / `Account No + Year + Month + Type` unless explicitly overridden), duplicate `Online_Payment` queues, duplicate active `RFP No`, already-RFP'd `Request ID`s, and already-`RFP Created` `Online_Payment` rows with structured `CONFLICT:` errors that auto-refresh the conflicting user's workspace.
- **Layer 2 (Zero-Sheet-Write `CacheService` Live Soft-Locks):** Added 4 endpoints (`opsLockList`, `opsLockAcquire`, `opsLockRelease`, `opsLockForceRelease`) with 12-min TTL claims in `ScriptCache` (`ubpp_soft_locks_v1`), showing live **`In use by [User]`** / **`Printing · [User]`** badges across **Bills Intake (`For_Process`)** and **Create RFP** (including Pre-RFP Print View).
- **New RBAC Mod (`48` Total):** Added **`Concurrency · Force Unlock` (`concurrency_force_unlock`)**, enabled by default for Administrator, Sub-Administrator, and Supervisor (audited to `Audit_Change_Log`).

### Improved — Online Payment Desk Tab 3 Safeguards (`OnlinePaymentDeskApp.tsx`, `OnlineDeskMobileView.tsx`, `OnlineReplenishmentPanel.tsx`, `onlineDeskService.ts`)
- Added `by <SyncSource>` attribution on replenished records, confirmation-guarded **`Untag / Revert to Pending`**, visible-only **Select All**, and a **`No GL Status`** warning.

---

## v1.26.1 — 2026-12-21 *(Frontend Only — `Code.gs v2.16.1` Unchanged)*

### Added & Unified — 100% Bill Intake Arrears & Advances Parity + Safe SOA Backfill (`billingService.ts`, `SoaProcessingWorkbench.tsx`, `SoaDirectoryView.tsx`, `RfpDisbursementWorkbench.tsx`, `dataIntegrityService.ts`, `DataIntegrityModal.tsx`)
- **Single-Source-of-Truth Arrears & Advances Calculation (`billingService.ts`):**
  - Exported shared `computeEffectiveSoaTotal()`, `computeSoaMathCheck()`, and `formatSoaTreatmentSummary()` helpers enforcing one universal rule across every intake and edit surface: **positive arrears (`Arrear > 0`) are excluded from `Total Due`** (`Expected Total = Current Due`), while **negative arrears / advance credits (`Arrear < 0`) reduce `Total Due`** (`Expected Total = Current Due + Arrear`). Fixed mojibake bullet in `'Overpayment · Credit Carryover'`.
- **Full 3-Screen Intake & Edit Parity:**
  - **Bills Intake (`SoaProcessingWorkbench.tsx`):** Manual `Encode Paper Bill` mode now auto-syncs `Total Due` via `computeEffectiveSoaTotal` when editing `Current Due` or `Arrear` (without overwriting manual overrides), and `Auto-sum` now excludes positive arrears with clear contextual button labels (`Auto-calc (Excl. +Arrear)` / `Auto-calc (Current − Credit)`).
  - **SOA Directory Edit (`SoaDirectoryView.tsx`):** Fixed arithmetic mismatch alert & `Auto-calc` button (formerly added positive arrears), added **Available Advance / Credit Balance** banner with one-click `Apply -₱X as Arrear`, positive-arrear exclusion warning, `Set as ₱0 Bill` shortcut, and live **Billing Treatment** preview.
  - **RFP → `Encode Paper Bill` Modal (`RfpDisbursementWorkbench.tsx`):** Upgraded to 100% parity with Bills Intake — added `Arrear / Prior Credit (₱)` with positive-arrear warning, `Amount Before Due (₱)` with Before-vs-After Due diff banner (`+10% After Due` / `Match Before Due`), `Grace Period`, `Date Submitted`, `One-Off / Unregistered Account`, `Ledger` popup button, Payee autocomplete, `Recommended Pay Method` badge, live Duplicate Detection, Arithmetic Mismatch check, Available Advance Credit banner, live Billing Treatment preview, and full validation. Fixed Zero Bill RFP batching bug so auto-closed Zero Bills / Full Advances never enter the active RFP batch.
- **Safe Reviewable SOA Arrears & Advances Backfill (`DataIntegrityModal.tsx` + `dataIntegrityService.ts`):**
  - Added new **`Arrears & Advances`** tab inside **Data Integrity Checker** (accessible from both **SOA Directory** and **RFP & Disbursement**) scanning existing active `SOA` rows for two patterns:
    1. **Positive Arrear Included in Total Due:** `Arrear > 0` where `Total Due ≈ Current Due + Arrear` → proposes resetting `Total Due` to `Current Due`. Rows already linked to an active RFP or Paid `Online_Payment` are flagged and **unchecked by default** (`Select Safe` skips them) so you consciously verify actual disbursed amounts before changing `Total Due`.
    2. **Missing Negative Arrear / Advance Credit:** `Arrear = 0` where `Total Due < Current Due` (not explained by `Amount Before Due`) → safely proposes additive `Arrear = Total Due − Current Due` (`safeByDefault = true`).
  - Reuses existing `opsBatchUpdateRows` on `SOA` with `SOA ID` row-safety guards and `Audit_Change_Log` auditing (zero `Code.gs` changes required).

---

## v1.26.0 — 2026-12-21 *(`Code.gs v2.16.1` Deployed & Verified Live)*

### Added & Executed Live — Phase 2A Live Lean-Schema & Phase 2B Split External Outbound Bridge (`Phase2SchemaOutboundPanel.tsx`, `Code.gs v2.16.1`, `billingService.ts`, `onlineDeskService.ts`)
- **Phase 2B Split Outbound Bridge (`P2B-INT` + `P2B-EXT`) — Verified Live:**
  - Connected and populated dedicated 5th writable spreadsheet **External Outbound Status DB** (`1yUbh3CxvA85JiAm9SCWOoENciRpxkWK04rzVfKrpNUA`, tab `Request_Status_Feed`, 14 columns: `Request ID`, `Account No`, `Year`, `Month`, `Helper`, `Transaction Type`, `RFP Number`, `RFP Date`, `CV Number`, `CV Date`, `Pay Type` [`Cheque`/`Online`/`Advance`], `Pay Date`, `Status`, `Last Updated`).
  - Stable-row in-place upsert (`syncExternalOutboundFeed_`) preserves row indices, formats ID/Account/Helper/RFP/CV columns as `@` plain text, and automatically runs alongside Internal Outbound (`PRF_Outbound_Feed`) via `drainAutoOutboundQueue()` with independent ON/OFF switches in Admin Console so you can cut over your Submission System formula with zero downtime.
- **Phase 2A Lean-Schema Hardening & Guided Admin Execution (`Admin Console → Data & Migration → Lean Schema & Outbound`) — Executed Live:**
  - **`P2A-01` (`opsTrimForProcessBlankRows` — `v2.16.1` `TextFinder` fix):** Detects true populated rows on `For_Process` via `A:E` (`matchFormulaText(false)`) to ignore empty trailing drag-down formulas down to row 50,500, and trimmed blank rows cleanly while keeping Row 1 `=QUERY(...)` and a 500-row growth buffer untouched.
  - **`P2A-02` (`opsBackfillSoaPayeeSite`):** Added `Payee`, `Site`, and `Is One-Off` headers to `SOA` and safely backfilled all **478 SOA rows** (`0` blank Payees).
  - **`P2A-03` Formula-Free Joins:** Hardened Portal (`billingService.ts`) and Standalone Online Desk (`onlineDeskService.ts`) post-join enrichment so lean `RFP_Request` and `Online_Payment` tabs hydrate cleanly from `SOA` + `LUT_Accnts`, and updated `Code.gs` `deskMarkPaidOnline` to write unified `Source Fund` without recreating legacy `Channel / Source Fund`.
  - **`P2A-04` (`opsSlimRfpRequestSchema`):** Flattened formula cells and removed the 14 redundant formula/lookup columns from `RFP_Request` (`32 → 18` pure-data cols, zero formulas, keeping `Expected Ebanking`, `Biller`, and `Developer`).
  - **`P2A-05` (`opsSlimOnlinePaymentSchema`):** Merged **20** `Channel / Source Fund` values into `Source Fund` and removed 7 redundant columns (`Online_Payment` now **18** lean columns).
  - **`P2A-06A` One-Off / Unregistered Account Support:** Added `One-Off / Unregistered Account` checkbox in SOA Intake & Edit SOA modal, plus `One-Off` filter pill and amber `One-Off` badge in SOA Directory.
- **Phase 2C Preserved (Untouched):** `Migrated_Bills_2026`, 2026 Cutover tools, and Internal `PRF_Outbound_Feed` remain active until Phase 2C is initiated. Pre-slim backup preserved in Drive (`Utility Bill V2027 - Backup 2026Dec22 Pre Slimdown`).

---

## v1.25.3 — 2026-12-21 *(Frontend Only — `Code.gs v2.15.0` Unchanged)*

### Improved — App-Wide Smart Date Inputs (`NumericDateInput.tsx`, `billingUi.ts`, + 8 Workbenches/Modals)
- **Effortless Typing + Calendar Picking in Every Date Field (`NumericDateInput`):**
  - **Live Auto-Hyphen Formatting:** Typing pure digits automatically inserts hyphens as you type (`12202026` → `12-20-2026`) without fighting Backspace or manual single-digit separators (`3-5`, `3/5`).
  - **Smart Shorthand Parsing (`billingUi.ts`):** Accepts `MMDD` (`1220`), `M/D` / `M-D` / `M.D` (`3/5` — assumes current year), `MMDDYY` (`122026` → `12-20-2026`), `MMDDYYYY` / `YYYYMMDD`, `YYYY-MM-DD`, dot/space separators, and `t` / `today`, with strict real-calendar date validation (rejects impossible dates like `02-31-2026` with a subtle rose border cue).
  - **Keyboard Shortcuts:** Press **`T`** (when empty or selected) for instant Today, **`↑` / `↓`** to step ±1 day, **`Enter`** to normalize shorthand immediately, and **`Esc`** to revert an invalid draft.
  - **Inline Controls:** Added 1-click **Clear (`×`)** button and built-in **Calendar Picker** button (`showPicker()` with Safari fallback) inside every `NumericDateInput`, with automatic compact sizing and dark-mode styling.
- **100% App-Wide Consistency (Replaced All 13 Remaining Raw `<input type="date">` Fields):**
  - Migrated `OnlineReportPanel` (From/To Date), `OnlinePaymentRfpBackfillModal` (Payment Date), `RfpEditModal` (RFP Date), `SoaDirectoryView` (Date Created From/To), `RfpDisbursementWorkbench` (Active & Cancelled RFP Date Created From/To), and `OnlineBorrowedPanel` (Date Borrowed & Date Returned in both editor and quick-return modal).
  - Slightly widened narrow date filter boxes in `HistoricalGlEntriesModal` (`w-28` → `w-36`) and `TransitoryCutoverWorkbench` (`w-32` → `w-36`) so `MM-DD-YYYY` + Clear + Calendar buttons always fit cleanly.

---

## v1.25.2 — 2026-12-20 *(Frontend Only — `Code.gs v2.15.0` Unchanged)*

### Fixed — Add-On Fee 2× Double-Count in `Online_Payment.Actual Amount Paid` (`billingService.ts`, `onlinePaymentBackfillService.ts`, `OnlinePaymentRfpBackfillModal.tsx`, `OnlineReportPanel.tsx`)
- **Root Cause Fixed (2 Write Paths):**
  1. **`createRfpBatch` (`billingService.ts`):** When creating an Online Liquidation RFP with add-on fees (e.g., `127.50` bill + `10.00` Transaction Fee), `Online_Payment.Actual Amount Paid` was backfilled from `line.onlineReceipt.amount` (combined `137.50`) while `Transaction Fee` / `Transfer Fee` also saved `10.00` — causing `Total Paid = Actual Paid + Fees` to double-count the fee (`147.50`). Now always writes **principal-only `line.amount`** (`127.50`) into `Actual Amount Paid` (or subtracts attached fees if falling back to receipt amount).
  2. **`scanOnlinePaymentRfpBackfillCandidates` (`onlinePaymentBackfillService.ts`):** Previously preferred `CV_OR.amount` (combined principal + fees) over `RFP_Request.RFP Amount` (bill principal) while also backfilling sibling fee columns. Now always prefers `RFP_Request.RFP Amount` (principal-only) first, and subtracts sibling fees if falling back to `CV_OR.amount`.
- **1-Click Repair for Already-Affected Sheet Rows:** **Backfill Online RFPs** now auto-detects existing `Online_Payment` rows where `Actual Amount Paid === RFP Principal + Fees` (`Fee 2× Fix` filter tab + amber warning showing `was 137.50 → 127.50`) so all previously double-counted rows can be repaired in 1 click (logged to `Audit_Change_Log`), and **Online Payment Report** flags affected rows with **`Fee 2× (use Backfill Fix)`**.

---

## v1.25.1 — 2026-12-20 *(Frontend Only — `Code.gs v2.15.0` Unchanged)*

### Improved — Online Payment Report: Original SOA vs. Actual Paid vs. In RFP Reconciliation (`OnlineReportPanel.tsx`)
- **Side-by-Side 3-Stage Columns & Totals:** Updated the Online Payment Report table, KPI strip, and CSV export to compare **Original SOA** (`SOA.Total Due`, `Before Due`, and `Queued` override cue if `Online_Payment.Total Due` differs) → **Actual Paid** (`Actual Amount Paid`, `Fees`, `Total Paid`, with `Before Due` match recognition so valid before-due payments aren't false-flagged) → **In RFP** (`RFP_Request` bill amount + connected fee RFP rows, with `vs Paid` variance badges & amber row highlights).
- **Amount Match / Audit Filter & Migrated Tagging:** Added an **Amount Match / Audit** filter (`Any Variance`, `Actual Paid ≠ In RFP`, `Original SOA ≠ Actual Paid`, `Original SOA ≠ In RFP`, `Matched Before Due`, `Migrated Only (MIG-*)`), clickable KPI variance shortcut, and `Migrated` row badges for quick auditing of migrated & before/after-due differences.
- **Expanded CSV Export:** Exports `Original SOA Total Due`, `Original SOA Before Due`, `Online Queued Due`, `Actual Paid`, `Transaction Fee`, `Transfer Fee`, `Total Paid`, `RFP Bill Amount`, `RFP Fee Amount`, `In RFP Total`, `Diff (Actual Paid - SOA)`, `Diff (In RFP - Total Paid)`, `Matched Before Due`, and `Migrated`.

---

## v1.25.0 — 2026-12-20 *(Frontend Only — `Code.gs v2.15.0` Unchanged)*

### Added — Special Rules Engine, Bocaue Water District Alt Account No. on RFP Print Files, Admin Special Rules Window & 2 Granular RBAC Mods
- **Bocaue Water District Special Rule (`RULE-BWD-ALT-ACCT`, Active Out-of-the-Box):**
  - Automatically resolves and prints **`LUT_Accnts.AccountNoAlt`** (Alt Account Number) across **all RFP print files** for **Bocaue Water District** (matching biller name, legal payee, code, or alias via `LUT_Billers` / `LUT_Accnts`):
    - **RFP Cover Slip** Particulars (`ACCOUNT NUMBER: <Alt Account No.>`),
    - **Multi-Account Summary** table Account No. column,
    - **12-Month Account Historical Ledger** header Account No.,
    - **Attached SOA Bill** labels & Print sidebar items, and
    - **Create RFP** live particulars preview (with a `Print Alt Acct` badge on matched selected lines).
  - Keeps primary `AccountNo` internally in `SOA` / `RFP_Request` and for 12-month ledger history joins & duplicate checks, and falls back cleanly to primary `AccountNo` (with a screen-only warning banner in the Print Window) if a matched account's `AccountNoAlt` is blank in `LUT_Accnts`.
- **Admin Console → Rules & Governance → Special Rules (`SpecialRulesAdminPanel.tsx`):**
  - Unified Admin window displaying both:
    1. **Configurable Biller & Print Rules** backed by the **`Special_Rules`** tab in `Utility Bill V2027` (auto-created with headers on first write using existing `Code.gs v2.15.0` generic CRUD — zero script republish or manual sheet edit required, fully logged to `Audit_Change_Log`), with Add/Edit modal, biller autocomplete (`LUT_Billers` + `LUT_Accnts` + `LUT_Dropdown`), live `LUT_Accnts` alt-account coverage counts, Enable/Disable toggle, and Delete with confirmation.
    2. **Built-In System & Processing Rules Registry** documenting all 14 portal-wide hardcoded business, print, and governance rules (e.g., `-2d` early pay cutoff, multi-month latest consolidation & arrears backtracking, same-Developer/Payee RFP lock, positive-arrear intake exclusion, Official RFP # lockout, Change Approvals guardrail, etc.) with search (`X` clear) and category filtering.
- **2 New Granular RBAC Module Permissions (`47` Total across `7` Tab Groups):**
  - `Admin · Special Rules (View)` (`special_rules_view`) — opens Admin Console → Special Rules in read-only mode (enabled by default for `Administrator`, `Sub-Administrator`, and `Supervisor`).
  - `Admin · Special Rules (Manage)` (`special_rules_manage`) — allows creating, editing, toggling, and deleting Configurable Special Rules (enabled by default for `Administrator` and `Sub-Administrator`).

---

## v1.24.8 — 2026-12-20 *(Frontend Only — `Code.gs v2.15.0` Unchanged)*

### Improved — Reports > Ledger Enter Auto-Select & App-Wide Search Clear Buttons (`X`)
- **Reports > Account Ledger (`ReportsView.tsx`):** Pressing **`Enter`** in the Account Smart Search box now automatically selects the matching account (prioritizing exact Account No. / normalized key / AccntID match, otherwise the top filtered match).
- **App-Wide Search Box Clear (`X`) Buttons:** Added a consistent inline **`X`** clear button to all remaining 22 search/filter boxes across the Main Portal and Online Payment Desk (`RfpDisbursementWorkbench`, `OnlineReportPanel`, `ApprovalsView`, `ContestedSoaPanel`, `ChangeLogView`, `AccountsBillersView` Billers tab, `AdminDashboard`, `RfpEditModal`, `RfpTransferModal`, `DataIntegrityModal`, `OnlinePaymentRfpBackfillModal`, `AccountMigrationPanel`, `TransitoryCutoverWorkbench`, `OnlinePaymentDeskApp`, `OnlineBorrowedPanel`, and `HistoricalGlEntriesModal`), achieving 100% coverage across all 31 search boxes app-wide.
- **Duplicate Modal Key Fix:** Prefixed `AccountLedgerPopupModal` (`ledger-*`) and `ContestedSoaDialog` (`contest-*`) keys so sibling dialogs never collide on `"none"` when closed.

---

## v1.24.7 — 2026-12-20 *(Frontend Only — `Code.gs v2.14.1` Unchanged)*

### Added — 10 Granular RBAC Module Permissions (`portal.ts`, `modules.ts`, `App.tsx`, `TopBar.tsx`, `ReportsView.tsx`, `OnlinePaymentDeskApp.tsx`, `OnlineDeskMobileView.tsx`, `OnlineBorrowedPanel.tsx`, `ContestedSoaPanel.tsx`, `SoaDirectoryView.tsx`, `OnlinePaymentWorkbench.tsx`, `RfpDisbursementWorkbench.tsx`)
- **Reports:** Added `OnlineReport` (`online_report`) — *Online Payment Report · View & Export*.
- **SOA Contested:** Added `SoaContest` (`soa_contest`) — *SOA Contested · Tag & Resolve* (gates `Contest`, `Edit Reason`, and `Resolve` across SOA Directory, Online Pay, and RFP Creation while keeping `Contested` tabs viewable).
- **Online Desk (Built-In Portal) — New `2b. Online Desk (Built-In)` RBAC group with 8 granular modules:**
  - `OnlineDeskAccess` (`online_desk_access`) — TopBar tab visibility
  - `OnlineDeskToPayView` (`online_desk_to_pay_view`) & `OnlineDeskToPayTag` (`online_desk_to_pay_tag`) — To Pay visibility & Mark Paid tagging
  - `OnlineDeskForRfpView` (`online_desk_for_rfp_view`) — For RFP visibility
  - `OnlineDeskLiqView` (`online_desk_liq_view`) & `OnlineDeskLiqTag` (`online_desk_liq_tag`) — Liquidation & GL visibility & GL/Replenish tagging
  - `OnlineDeskBorrowedView` (`online_desk_borrowed_view`) & `OnlineDeskBorrowedTag` (`online_desk_borrowed_tag`) — Borrowed visibility & Add/Edit/Return/Delete tagging

---

## v1.24.6 — 2026-12-19 *(Frontend Only — `Code.gs v2.14.1` Unchanged)*

### Fixed & Improved — Online Desk `Accounting View` Polish (`OnlinePaymentDeskApp.tsx`, `OnlineDeskMobileView.tsx`)
- Fixed temporary flash of `2. For RFP` and `4. Borrowed` tabs while `deskReadWorkspace` is loading (tabs now wait until `effectiveScope` resolves).
- Enabled **`Export CSV`** (`Fund_Liquidation_GL_<date>.csv`) for `Accounting View` in both Desktop and Mobile views.
- Enforced **Pending-only** listing in `Accounting View` (excluded liquidated/replenished RFPs from rows, Critical counts, and GL Status options, and hid the `Pending | Replenished | All` toggle).

---

## v1.24.5 — 2026-12-19 *(`Code.gs v2.14.1` — Redeploy Required for `accounting_view` Scope)*

### Added — Online Desk `Accounting View` Scope (`accounting_view`)
- **Admin PIC Access Manager (`OnlineDeskAccessPanel.tsx`, `billing.ts`):** Added **`Accounting View (Liquidation Only · View GL)`** to the Allowed Desk Scope dropdown and role badges.
- **Online Payment Desk (`OnlinePaymentDeskApp.tsx`, `OnlineDeskMobileView.tsx`):**
  - Displays **Fund Liquidation & GL Tracker** only (hides Tabs 1, 2, and 4).
  - Allows **View GL** (`Historical GL Entries`, GL Status badge/timeline, `History`) while removing `+ Log GL`, `Tag Replenished`, `Tag Selected Replenished`, and selection checkboxes.
  - Hides `For RFP (Paid, No RFP Yet)` and `RFP Created (Awaiting Credit)` KPI cards (Desktop) and `Pending RFP` (Mobile).
- **Backend (`scripts/google-apps-script/Code.gs v2.14.1`):** Whitelisted `'accounting_view'` in `createOnlineDeskAccess_` / `updateOnlineDeskAccess_` and enforced strict read-only server guards across all desk write actions.

---

## v1.24.4 — 2026-12-19 *(Frontend Only — `Code.gs v2.14.0` Unchanged)*

### Performance — O(1) WeakMap-Cached Ledger Index (`billingService.ts`, `AccountLedgerPopupModal.tsx`)
- Added `getOrBuildLedgerSnapshotIndex()` (`WeakMap<BillingWorkspaceSnapshot, LedgerSnapshotIndex>`) in `billingService.ts`, indexing `migratedByAcct`, `soaByAcct`, `rfpByAcct`, `onlineByAcct`, `cvOrByRfp`, and `rfpAccountCountByRfpNo` once per snapshot.
- Eliminates repeated 5,000+ row full-table scans & regex normalizations in `buildAccountHistoricalLedger()` across **Printable RFP Modal**, **Quick Ledger Popup**, **Bill Intake**, and **Reports** (~50× faster on multi-account RFPs).

---

## v1.24.3 — 2026-12-19 *(Frontend Only — `Code.gs v2.14.0` Unchanged)*

### Added — Portal-Only Desktop CSV Exports for To Pay Online & Fund Liquidation (`OnlinePaymentDeskApp.tsx`)
- Added **`Export CSV`** buttons in Desktop mode **exclusively inside the built-in Portal** (`isEmbedded === true`, hidden on standalone per-PIC links and mobile view) for:
  - **Tab 1 (`1. To Pay Online`):** `To_Pay_Online_<date>.csv` (plain numeric amounts, UTF-8 BOM).
  - **Tab 3 (`3. Fund Liquidation & GL Tracker`):** `Fund_Liquidation_GL_<date>.csv` (plain numeric amounts, UTF-8 BOM, including GL Critical Flags & Expected Date).

---

## v1.24.2 — 2026-12-19 *(Frontend Only — `Code.gs v2.14.0` Unchanged)*

### Improved — Fund Liquidation Expected Date First, Sorting & Collapsible Grouping (`OnlinePaymentDeskApp.tsx`, `OnlineDeskMobileView.tsx`)
- Moved **`Expected Date & Age`** to the first data column in Desktop Fund Liquidation (and displayed `Exp: <date>` first in Mobile cards).
- Sorted Liquidation RFPs by **Expected Date** (earliest first, blanks last) → **Developer** (A→Z) → **RFP No**.
- Added **`Group by Expected Date`** toggle (default ON) with collapsible group headers, **`Collapse All` / `Expand All`**, and **always-start-collapsed** behavior across Desktop and Mobile.

---

## v1.24.1 — 2026-12-19 *(Frontend Only — `Code.gs v2.14.0` Unchanged)*

### Improved — Quick Printable Ledger Popup, Liquidation GL Critical Flags & Online Desk UX
- **Printable `Ledger` Button Across 5 Workbenches (`src/components/AccountLedgerPopupModal.tsx`):**
  - Added a reusable printable-style Account Ledger modal (Year switcher, Non-Bill SOA toggle, numbers-only amounts, Print button) wired into:
    1. **Bill Intake** (`SoaProcessingWorkbench.tsx` — beside `Account No` in form)
    2. **SOA Directory** (`SoaDirectoryView.tsx` — row actions)
    3. **Online Pay** (`OnlinePaymentWorkbench.tsx` — left SOA queue & right `Online_Payment` list actions)
    4. **RFP Creation** (`RfpDisbursementWorkbench.tsx` — both SOA selection & Online selection tables)
    5. **CV & Releases** (`RfpDisbursementWorkbench.tsx` — inside each expanded account card)
- **Liquidation GL Status Filter & Critical Flag (`onlineDeskService.ts`, `OnlinePaymentDeskApp.tsx`, `OnlineDeskMobileView.tsx`, `billing.ts`):**
  - Added `classifyGlStatusFlag()` flagging **Returned**, **Cancelled**, **Not Submitted**, and **No GL Status** as **`CRITICAL`** with red badges/highlights, a one-click **`Critical (N)`** toggle, a **GL Status** filter dropdown, and `RETURNED` / `NOT SUBMITTED` / `CANCELLED` presets.
- **Online Desk `4. Borrowed` Refinements (`OnlineBorrowedPanel.tsx`):**
  - Simplified **Tag Returned** into a compact 3-field popup (Date prefilled today, Amount prefilled, Remarks).
  - Streamlined Mobile `Borrowed` layout: shrunk `Outstanding` & `Returned` KPI panes placed below Search, removed redundant mobile `Sync` / `Source Fund` filter / `CSV` export, and renamed `Log Borrowed` → **`Add`**.
- **Desktop Default View (`OnlinePaymentDeskApp.tsx`):**
  - Changed Online Desk default layout to **Desktop** (`ubpp_online_desk_layout_v2`), while narrow mobile viewports (`≤ 767px`) continue to auto-render Mobile View.

---

## v1.24.0 — 2026-12-19 *(`Code.gs v2.14.0` — Redeploy Required for `Online_Borrowed` Sheet)*

### 1. Online Desk → `4. Borrowed` Tab & Auto-Created `Online_Borrowed` Sheet (`Code.gs v2.14.0`, `src/online-desk/OnlineBorrowedPanel.tsx`, `OnlinePaymentDeskApp.tsx`, `OnlineDeskMobileView.tsx`, `TopBar.tsx`)
- Added **`Online_Borrowed`** sheet in `Utility Bill V2027` (auto-created with frozen dark header row & `#,##0.00` formatting on first read/write): `Borrow ID`, `Date Borrowed`, `Borrower`, `Source Fund`, `Purpose`, `Amount`, `Status`, `Amount Returned`, `Date Returned`, `Reference / Proof`, `Remarks`, `Created By`, `Updated At`.
- Added `opsReadOnlineBorrowed`, `opsSaveOnlineBorrowed`, `opsDeleteOnlineBorrowed` (Portal mode) and `deskSaveBorrowed`, `deskDeleteBorrowed` (PIC token mode) + `borrowedRows` in `deskReadWorkspace` with full audit logging.
- Added **`4. Borrowed`** tab to Desktop & Mobile Online Payment Desk and the Portal TopBar Online Desk dropdown, with KPI cards, Source Fund balance pills, Status/Fund/Search filters, `+ Log Borrowed`, `Edit`, one-click `Return`, `Delete`, and plain-number CSV export.

### 2. Ledger `?` Currency Artifact Fix & Plain-Number CSV Standardization (`ReportsView.tsx`, `RfpPrintableModal.tsx`, `SoaDirectoryView.tsx`, `RfpDisbursementWorkbench.tsx`)
- Removed `₱` (`U+20B1`) prefixes from all Account Ledger & Printable Account Ledger amount cells and totals so amounts render cleanly as numbers only (`15,898.91`), preventing `?` glyphs in PDF printers/fonts.
- Standardized CSV exports to emit plain numeric amounts (`15898.91`, stripping `₱`) with UTF-8 BOM (`\uFEFF`) so Excel renders cleanly.

### 3. Online Payment Report (`src/components/OnlineReportPanel.tsx`, `ReportsView.tsx`, `TopBar.tsx`, `App.tsx`)
- Added **`Online Payment Report`** as the 4th item in the **Reports** dropdown with Date Basis (`Payment Date` / `Due Date` / `RFP Date` / `Date Added`) + Date Range, Status, Source Fund, Developer, Payee, and Search filters, KPI summary strip + Source Fund breakdown, Print view, and plain-number CSV export.

### 4. SOA Contested Tagging & Dedicated `Contested` Tabs (`src/components/ContestedSoaPanel.tsx`, `billingService.ts`, `RfpDisbursementWorkbench.tsx`, `OnlinePaymentWorkbench.tsx`, `SoaDirectoryView.tsx`, `OnlinePaymentDeskApp.tsx`)
- Added additive `SOA` columns (`Contest Status`, `Contest Reason`, `Contested Date`, `Contested By`) auto-synced via `opsSyncHeaders` and `setSoaContestedStatus()` (which also syncs any matching unpaid `Online_Payment` row to `Contested` / `Pending`).
- Contested SOAs are automatically excluded from `Create RFP`, `Online Payment` queueing, and Online Payment Desk `1. To Pay Online`.
- Added dedicated **`Contested`** tabs in both **RFP Creation** and **Online Creation**, plus **`Contest` / `Resolve`** actions in **SOA Directory**, **RFP Creation**, and **Online Creation**, and a rose **`Contested`** badge + filter pill in SOA Directory.

---

## v1.23.8 — 2026-12-18 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Improved — Multi-Month Consolidation Anchored on Latest Month with Arrears Backtracking (`src/utils/onlineMultiMonth.ts`, `src/online-desk/OnlinePaymentDeskApp.tsx`, `src/online-desk/OnlineDeskMobileView.tsx`, `src/components/OnlinePaymentWorkbench.tsx`)
- **Consolidated Latest-Month View in `1. To Pay Online`:** Accounts with 2+ queued unpaid months now automatically consolidate onto a single entry for the **most current (latest) month** in both Mobile and Desktop views, preventing separate duplicate month cards and double-counted group/header subtotals.
- **Prior-Month Arrears Backtracking Check:** Automatically backtracks previous unpaid months (including cumulative 3+ month billing chains) against the latest SOA's encoded **`Arrear`**:
  - When encoded arrears match the prior month(s), the consolidated payable uses **only the latest month's `Total Due`** (which already includes the arrears).
  - When the latest SOA has `₱0` arrears encoded while prior unpaid months exist, the consolidated payable safely adds the non-double-counted prior balance and flags **`Arrears unencoded`**.
  - When encoded arrears differ from prior months (e.g. penalty or partial credit), the latest `Total Due` is preserved with a compact **`Diff ±₱X`** indicator.
- **Compact Month + Amount Arrear Tags:** Replaced verbose multi-month clutter in `1. To Pay Online` with compact tags showing each prior month and its amount (e.g., `Oct ₱22.00 ✓`).
- **Online Payment Workbench Alignment:** Updated `Inspect → Consolidate Unpaid Months` in **Online Payment Workbench** to use the same arrears-backtracking calculation (eliminating double-counting), persist `CoveredPeriods`, and exclude consolidated older rows from right-pane totals.

### Fixed — End-to-End Multi-Month Paid Tagging (`src/online-desk/OnlinePaymentDeskApp.tsx`, `src/components/RfpDisbursementWorkbench.tsx`, `src/components/RfpEditModal.tsx`, `src/components/RfpTransferModal.tsx`, `src/components/OperationsOverview.tsx`, `src/components/SoaDirectoryView.tsx`)
- **Single & Batch Multi-Month Mark Paid:** Marking a consolidated latest-month entry as **Paid Online**—whether individually or inside a multi-account batch—now always tags the latest row **`Paid Online`** (with `Actual Amount Paid` + `CoveredPeriods`) AND tags every superseded older row **`Consolidated into <Latest Month>`** (with blank `Actual Amount Paid` and shared `Payment Date` / `Payment Ref` / `Source Fund` / `Paid By`).
- **Downstream Exclusion & Status Badge:** Excluded `Consolidated into ...` rows from **Create RFP → From Online Payment**, **Edit RFP**, **Transfer RFP**, and **Operations Overview** KPI totals, and displayed a violet **`Consolidated`** badge (instead of `Queued Online`) in **SOA Directory**.

---

## v1.23.7 — 2026-12-18 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Added — Temporary `Backfill Online RFPs` Button Next to Integrity Checker (`src/services/onlinePaymentBackfillService.ts`, `src/components/OnlinePaymentRfpBackfillModal.tsx`, `src/components/RfpDisbursementWorkbench.tsx`, `src/components/SoaDirectoryView.tsx`)
- **One-Click Historical Backfill Scanner & Review Modal:** Added a temporary **`Backfill Online RFPs`** button right beside the **Integrity** button in both **RFP & CV Disbursement** and **SOA Directory**, showing the live count of previously tagged `Online_Payment` rows that already have an active RFP in `RFP_Request` but are still missing native payment fields.
- **Non-Destructive Multi-Source Backfill:** Resolves blank **`Payment Date`** (priority: matching `CV_OR` Receipt Date → `RFP_Request` Payment Date → optional `RFP Date` fallback), **`Actual Amount Paid`**, **`Payment Ref / OR`**, sibling **`Transaction Fee` / `Transfer Fee`** lines, **`Status`** sync (`RFP Created` / `Paid & Liquidated`), and optional blank **`Paid By`**. Existing recorded values on `Online_Payment` are locked and never overwritten, and every row's proposed Date, Actual Paid, and Ref can be reviewed/edited before applying in confirmed 75-row chunks (with automatic native header sync and zero `Code.gs` changes).
- **Tracked for Cleanup:** Registered as Monitored Temporary Item #4 so it can be cleanly removed once historical backfill is complete.

---

## v1.23.6 — 2026-12-18 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Improved — Automatic `Online_Payment` Payment Date & Details Backfill on RFP Tagging (`src/types/billing.ts`, `src/services/billingService.ts`, `src/components/RfpDisbursementWorkbench.tsx`)
- **Per-Row Payment Backfill (`createRfpBatch`):** When creating an Online Liquidation RFP from **`From Online Payment`** (including migrated PRF entries that jumped straight from *To Pay / Queued Online* to RFP), any blank **`Payment Date`**, **`Actual Amount Paid`**, **`Payment Ref / OR`**, **`Paid By`**, **`Transaction Fee`**, or **`Transfer Fee`** cell on the linked `Online_Payment` row is automatically backfilled from the receipt tagging input alongside `Status = "RFP Created"`. Missing native header columns on `Online_Payment` are synced automatically via `opsBatchUpdateRows` (zero `Code.gs` changes).

### Improved — Mobile View Applied as Default in Online Payment Desk (`src/online-desk/OnlinePaymentDeskApp.tsx`, `src/online-desk/OnlineDeskMobileView.tsx`)
- **Mobile View Active by Default:** Online Payment Desk now launches directly in **Mobile View** by default (persisted in `localStorage` under `ubpp_online_desk_layout_v1`, with the `Desktop | Mobile` switcher still available on wider screens).
- **Compact Mobile App Header & Safe-Area Navigation:** Replaced the multi-line desktop header on narrow phone screens with a clean single-row mobile app bar (`Online Desk`, compact PIC/role subtitle, Install, Refresh, Theme) and added `env(safe-area-inset-bottom)` spacing on the fixed bottom navigation and floating action bars for installed PWA home-screen use.

---

## v1.23.5 — 2026-12-18 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Fixed — Unpaid Migrated PRFs Wrongly Tagged as Paid / For RFP (`src/services/billingService.ts`, `src/components/TransitoryCutoverWorkbench.tsx`, `src/components/RfpDisbursementWorkbench.tsx`, `src/components/OperationsOverview.tsx`, `src/components/RfpEditModal.tsx`, `src/components/RfpTransferModal.tsx`, `src/online-desk/OnlinePaymentDeskApp.tsx`)
- **Centralized Payment Evidence Guard (`isOnlinePaymentRecordPaid`):** Added a shared payment-evidence helper so migrated `MIG-*` rows in `Online_Payment` are treated as **Paid Online / For RFP** *only* when actual payment evidence exists (`Payment Date`, `Paid By`, `Payment Ref / OR`, or `Actual Amount Paid`) or when status is already `RFP Created` / `Liquidated`. Legacy migrated PRFs stamped `Status = "Paid"` with blank payment fields now stay in **Queued Online** (Main App) and **1. To Pay Online** (Online Payment Desk) until actually paid.
- **2026 Cutover Safe Default (`prfOnlineStatus = 'Auto'`):** Updated `TransitoryCutoverWorkbench` and `buildTransitoryCutoverPayloads` so newly promoted `PRF without RFP` rows default to **`Auto`** — writing `Paid Online` only if a `Payment Date` exists, and `Pending` otherwise.

### Improved — Mobile-First Bottom Sheets for All Online Payment Desk Popups (`src/online-desk/OnlinePaymentDeskApp.tsx`, `src/online-desk/HistoricalGlEntriesModal.tsx`, `src/components/ConfirmModal.tsx`)
- **All 6 Online Desk Popups Redesigned for Mobile:** Converted **View SOA**, **Mark Paid Online**, **Log GL Update**, **Tag Replenished**, **Historical GL Entries**, and **Confirmation (`ConfirmModal`)** into touch-first mobile bottom sheets (with drag handles, safe-area pinned 44px `grid-cols-2` action bars, dark-mode support, and single-column 40px inputs — also sized neatly inside the desktop Mobile Preview frame).
- **View SOA Mobile Tabs:** Replaced the cramped split pane on mobile with a clean **`SOA Details` | `Bill Scan`** 2-tab switcher and a prominent Total Due card.
- **Historical GL Entries Mobile Cards:** Replaced the 7-column desktop table with stacked zero-scroll filters and card-based GL timeline entries on mobile.

---

## v1.23.4 — 2026-12-18 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Improved — Mobile Online Payment Desk Ergonomics, Always-Collapsed Defaults, Confirmations & Standalone Mobile PWA Install (`src/online-desk/OnlineDeskMobileView.tsx`, `src/online-desk/OnlinePaymentDeskApp.tsx`, `online-desk.html`, `public/online-desk.webmanifest`, `src/online-desk/main.tsx`, `vite.config.ts`)
- **Standalone Mobile PWA Installability:** Added dedicated `/public/online-desk.webmanifest` (`short_name: "Online Desk"`, `display: "standalone"`), mobile/iOS PWA meta tags in `online-desk.html`, `OfflineIndicator` + `PWAUpdatePrompt` service-worker registration in `src/online-desk/main.tsx`, header `Install App` (`PWAInstallButton`) in standalone Online Desk, and automatic PIC access token persistence (`ubpp_online_desk_token_v1`) so installed home-screen launches reconnect seamlessly.
- **Tab 1 — To Pay (Mobile):** Always loads with all groups/subgroups **collapsed** (resets collapsed on refresh or grouping changes); added **Expand All** / **Collapse All** buttons; resized **Copy Acct**, **View SOA**, and **Mark Paid** into a full-width, single-row, zero-wrap 3-column action grid; added **Deselect All** in both the toolbar and floating multi-select bar; added a **`Confirm Mark Paid Online`** confirmation dialog summarizing bills, totals, Date Paid, Source Fund, and Channel/Ref before writing to `Online_Payment`.
- **Tab 2 — For RFP (Mobile):** Eliminated horizontal toolbar scrolling with a compact 2-row grid for Developer/Fund filters, Date Paid/Payee toggles, and **Expand All** / **Collapse All**; always loads **collapsed**; resized card **View SOA** button; removed **CSV** export button from Mobile View.
- **Tab 3 — Liquidation & GL (Mobile):** Every RFP card now **starts collapsed** as a compact summary row (tap header to expand full GL status, Covered SOAs, and actions); added **Expand All** / **Collapse All** and **Deselect All** in a zero-scroll toolbar; added a **`Confirm Fund Replenishment`** confirmation dialog summarizing RFPs, Combined Total, Date Funds Received, and Remarks before writing to `Online_Replenishment`.
- **Zero Backend Changes:** `Code.gs v2.13.3` unchanged — no Apps Script republish or Google Sheet edits required.

---

## v1.23.3 — 2026-12-18 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Added — Interactive Mobile View & Desktop/Mobile Preview Switcher for Online Payment Desk (`src/online-desk/OnlineDeskMobileView.tsx`, `src/online-desk/OnlinePaymentDeskApp.tsx`)
- **Touch-First Mobile Workbench Across All 3 Tabs (`OnlineDeskMobileView.tsx`):** Built a dedicated responsive mobile card experience covering **`1. To Pay Online`** (tap-to-copy Account No, 1-tap `View SOA`, `Mark Paid`, multi-month `Consolidate & Pay`, collapsible groups, sticky multi-select CTA), **`2. For RFP`** (paid principal + fees breakdown, `Xd for RFP` aging badge, Source Fund & payment ref metadata, quick `CSV` export), and **`3. Fund Liquidation & GL Tracker`** (pending/replenished/all filter, clickable latest GL status strip, expandable Covered SOAs, `History (N)`, `Log GL`, and single/batch `Tag Replenished`), anchored by a pinned bottom 3-tab thumb navigation bar with 44px+ touch targets.
- **Automatic Mobile Activation + Live Desktop Preview Switcher (`OnlinePaymentDeskApp.tsx`):** Automatically activates full-bleed on phone viewports (`< 768px`) and adds a **`Desktop | Mobile`** layout toggle right in the Online Payment Desk header so desktop users can immediately preview and interact with the real mobile interface inside a centered `420px × 760px` phone frame using live workspace data and all existing modals.
- **Zero Backend Changes:** `Code.gs v2.13.3` unchanged — no Apps Script republish or Google Sheet edits required.

---

## v1.23.2 — 2026-12-18 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Added — Optional Non-Bill Ledger Toggle in RFP Print Customize Fields (`src/components/RfpPrintableModal.tsx`)
- **Opt-In `Include Non-Bill Ledger` Toggle:** Added an **`Include Non-Bill Ledger`** checkbox inside the RFP Print Window's **Customize Fields** panel (off by default, remembered in `localStorage` via `ubpp_print_include_non_bill_ledger_v1`) showing the live count of non-bill entries across the accounts in the RFP.
- **Consistent Ledger Totals & Automatic 2-Up Re-Packing:** When unchecked, hides the Non-Bill SOA Entries (Fees, Surcharges & Other Charges) sub-table and keeps the ledger footer aligned strictly to the visible 12-month bill rows (`Total Requested`, `Total Paid`, `Total Bill Amount`), automatically re-measuring ledger heights for optimal Smart Pack 2-up Letter page packing.
- **Zero Backend Changes:** `Code.gs v2.13.3` unchanged — no Apps Script republish or Google Sheet edits required.

---

## v1.23.1 — 2026-12-17 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Fixed — Missing `Online_Payment → Payment Date` Column & `"No Date Paid"` Rows (`src/services/onlineDeskService.ts`, `src/services/billingService.ts`, `src/types/billing.ts`)
- **`opsSyncHeaders` Parameter Bug (`requiredHeaders` → `headers`):** Fixed both **`submitPortalMarkPaidOnline`** (Main Portal embedded Online Desk) and **`commitPrfScheduleImport`** (Admin → Online Desk → Non-Destructive PRF Schedule Import) in `src/services/onlineDeskService.ts`, which were sending `requiredHeaders` instead of `headers` to `Code.gs` `opsSyncHeaders`. Because `Code.gs` expects `body.headers`, the additive columns (`Payment Date`, `Actual Amount Paid`, `Transaction Fee`, `Transfer Fee`, `Source Fund`, `Channel / Source Fund`, `Payment Ref / OR`, `Paid By`, `Payment Remarks`, `CoveredPeriods`) were never appended to `Online_Payment` — causing `opsBatchUpdateRows` to write `Status = "Paid Online"` while silently dropping `Payment Date` and tagging imported/paid rows as **`No Date Paid`** in `2. For RFP`.
- **Defense-in-Depth Header Sync on Batch Updates:** Added `headers: ONLINE_PAYMENT_NATIVE_EXTRA_HEADERS` to both `opsSyncHeaders` and `opsBatchUpdateRows` payloads so `Online_Payment` headers are guaranteed to sync before writing.
- **Complete PRF Schedule Backfill (`previewPrfScheduleImport` / `commitPrfScheduleImport`):** Added normalized `Helper` fallback matching alongside `Month_Year_AccountNo`, standardized `Payment Date` formatting, and carried over `Actual Amount Paid`, `Source Fund`, and `Payment Remarks` from `PRF To Pay V2`. Re-running **Admin → Online Desk → Dry-Run Preview Import → Commit Non-Destructive Import** now creates the missing `Online_Payment` columns automatically and backfills all previously dropped Payment Dates, Fees, Channels, and Source Funds from `PRF Schedule`.
- **2026 Cutover `PRF without RFP` & Schema Sync:** Updated `buildTransitoryWritePayloads` (`src/services/billingService.ts`) to copy `Migrated_Bills_2026!Payment Date` into `Online_Payment!Payment Date` when present, and added `Payment Remarks` + `CoveredPeriods` to `DEFAULT_ONLINE_PAYMENT_HEADERS` (`src/types/billing.ts`).
- **Zero Backend Changes:** `Code.gs v2.13.3` unchanged — no Apps Script republish or manual Google Sheet edits required.

---

## v1.23.0 — 2026-12-17 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Added — RFP Cancellation "Transfer to New RFP" Workflow (`src/components/RfpTransferModal.tsx`, `src/services/billingService.ts`, `src/components/RfpDisbursementWorkbench.tsx`)
- **Cancel & Transfer to 1 or Multiple Split RFPs:** Added a dedicated **Transfer** action on eligible active RFPs (`Pending CV` / `Cheque Released`, enforcing all existing `canCancelRfp` + `canCreateRfp` rules) plus a 1-click **`Transfer to New RFP…`** switcher inside the regular Cancel RFP modal.
- **Move All, Move Some (Partial), or Split Across RFPs:** Supports moving all original lines into 1 replacement RFP, splitting lines across multiple replacement RFPs (`+ Split into Another RFP` / `Split 1 per Line`), or leaving selected lines untransferred (`Return to Without RFP`). Also supports adding other available same-Developer/same-Payee SOAs during transfer.
- **Edit Before Transfer:** Inline-editable `RFP Amount` per row plus expandable field editors (`Biller`, `Site`, `Month`, `Year`, `Transaction Type`, `Cycle From`, `Cycle To`, `Due Date`, `Consumption`, `Developer`) and per-target `RFP Date`, `Mode / Pay Type`, and `E-Banking Account` before committing.
- **Strict Adherence to Old Cancellation Rules (Atomic `opsMultiWrite`):** Cancels and permanently archives the original RFP in **4. Cancelled RFPs** with `[Transferred to: ...]` stamp, restores untransferred SOAs to `Without RFP`, restores untransferred Online Liquidation `Online_Payment` rows to their exact prior statuses (via `previewCancelRfpImpact`), carries over matching `CV_OR` online receipts for transferred lines, logs full `CANCEL` + `CREATE` audit entries, and triggers `PRF_Outbound_Feed` sync.
- **Smart Post-Transfer Printing Redirect:** When **1** replacement RFP is created, opens its **Print Window** immediately; when **2 or more** RFPs are created, directs the user to the **RFP List (`2. RFP & CV Releasing`)** with a highlighted **"Replacement RFPs Ready to Print"** quick-print bar for every new RFP.

### Added — Automatic `"Cancelled RFP: [RFP Number]"` Printed Top Header (`src/components/RfpPrintableModal.tsx` + `src/services/billingService.ts`)
- **Auto-Resolved Cancelled RFP Lineage:** Automatically detects prior cancelled RFP number(s) replaced by any active or draft RFP (both direct `[Transferred to: ...]` links and any SOA re-processed after a regular RFP cancellation) with zero sheet schema changes.
- **Top of Printed RFP Form:** Automatically appends **`Cancelled RFP: [RFP Number]`** cleanly at the very top of the printed RFP cover slip (editable in Print Options if an override is ever needed) and displays a compact `Cancelled RFP: ...` reference beneath the RFP number in the RFP List.
- **Zero Backend Changes:** `Code.gs v2.13.3` unchanged — no Apps Script republish or Google Sheet edits required.

---

## v1.22.5 — 2026-12-17 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Fixed — Missing `Latest GL Status` in Fund Liquidation & GL Tracker (`src/services/onlineDeskService.ts` + `src/online-desk/OnlinePaymentDeskApp.tsx`)
- **`GL_Tracker` Live Header Mapping (`parseGlTrackerTable`):** Fixed the portal-mode `GL_Tracker` reader to recognize the live sheet headers `Date` and `RFP` (in addition to `Date Checked` / `RFP Key` aliases and positional `A:E` fallbacks), resolving the bug where non-empty `GL Status` rows parsed with an empty `rfpKey` and displayed `No GL update yet`.
- **Normalized RFP Key & Bare-Number Matching (`normalizeGlRfpKey` / `extractBareRfpNo`):** Normalized spacing/underscore variations (`DEV - RFP`, `DEV_RFP`) and added safe bare-RFP-number fallback matching across `OnlinePaymentDeskApp.tsx` and `HistoricalGlEntriesModal.tsx` so `Latest GL Status`, stage timelines, and `Online_Replenishment` lookups stay synced in both Main Portal Desk and standalone `online-desk.html`.

### Added — Per-Row RFP-Specific Historical GL Entries (`src/online-desk/OnlinePaymentDeskApp.tsx` + `src/online-desk/HistoricalGlEntriesModal.tsx`)
- **Row-Level `History` Button & Clickable `Latest GL Status` Badge:** Every RFP row in **3. Fund Liquidation & GL Tracker** now includes a **`History`** action button (with milestone count badge, also accessible in read-only mode), a clickable **`Latest GL Status`** badge, and an **`Open Full History`** shortcut inside the expanded timeline panel.
- **Single-RFP Scoped Modal + 1-Click Switch to All RFPs:** Clicking a row opens **`HistoricalGlEntriesModal`** scoped strictly to that RFP (`GL History — <RFP Key>`) with per-RFP CSV export (`GL_History_<rfpKey>_<date>.csv`) and a **`View All RFPs (N)`** button in the modal header to expand back to the full multi-RFP history log.
- **Zero Backend Changes:** `Code.gs v2.13.3` unchanged — no Apps Script republish or Google Sheet edits required.

---

## v1.22.4 — 2026-12-17 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Added — Main Portal `Online Desk` Dropdown Tab & Integrated Desk Mode
- **TopBar `Online Desk` Dropdown (`src/components/TopBar.tsx` + `src/App.tsx`):** Added an **`Online Desk`** navigation tab with a dropdown selector (desktop TopBar + mobile navigation drawer) modeled after `Reports`, letting authenticated portal users jump directly into:
  1. **1. To Pay Online**
  2. **2. For RFP**
  3. **3. Fund Liquidation & GL** *(includes the `Historical GL Entries` explorer)*
- **Embedded Main-Portal Mode (`src/online-desk/OnlinePaymentDeskApp.tsx` + `src/services/onlineDeskService.ts`):**
  - Runs the full Online Payment Desk directly inside the Main Portal (`online_desk` lazy-loaded route) using the logged-in user's identity and existing Online Pay / Replenishment RBAC permissions (including read-only enforcement for Viewer roles) with zero PIC bookmark token required.
  - Uses existing `Code.gs v2.13.3` `ops*` actions (`opsReadMultiple`, `opsSyncHeaders`, `opsBatchUpdateRows`, `opsBatchAppendRows`, `opsAppendGlTrackerRows`, `opsUpsertOnlineReplenishment`) so **no Apps Script republish is needed**.
  - Standalone `online-desk.html?k=<token>` links for external PICs remain 100% unchanged and fully operational.

---

## v1.22.3 — 2026-12-17 *(Frontend Only — `Code.gs v2.13.3` Unchanged)*

### Added — Historical GL Entries Explorer in Fund Liquidation & GL Tracker
- **`Historical GL Entries (N)` Button (`src/online-desk/OnlinePaymentDeskApp.tsx`):** Added directly in the **3. Fund Liquidation & GL Tracker** toolbar with a live count of all `GL_Tracker` rows (including logged updates for pending/replenished RFPs as well as historical/imported `PRF Schedule` entries no longer in active `RFP_Request`).
- **`HistoricalGlEntriesModal` (`src/online-desk/HistoricalGlEntriesModal.tsx`):**
  - **KPI Summary Strip:** Matching entries vs. total, unique RFPs tracked, Pending / Replenished / Archived breakdown, and latest GL milestone date.
  - **Filtering & Search:** Live search across `RFP Key`, `Developer`, `GL Status`, `Logged By`, `Source Fund`, and dates; dropdown filters for **Developer**, **GL Status**, and **RFP Scope** (`All`, `Pending RFPs`, `Replenished RFPs`, `Historical / Unlinked`), plus `MM-DD-YYYY` **GL Date From–To** range filter and 1-click Reset.
  - **Dual View Modes:** Switch seamlessly between **Chronological** log (newest first, with per-stage elapsed day deltas `+Nd from RFP / prev`, RFP amount, source fund, and replenishment status) and **Grouped by RFP** timeline cards.
  - **CSV Export:** Exports the currently filtered historical GL entries (`Historical_GL_Entries_YYYY-MM-DD.csv`).
- **Zero Backend Changes:** Reuses the complete `glTrackerRows` payload already returned by `deskReadWorkspace` in `Code.gs v2.13.3`.

---

## v1.22.2 — 2026-12-17 (`Code.gs v2.13.3`)

### Added — Online Payment Desk Multi-Month Consolidation, Auto Fee-SOA Creation, `-2d` Cutoff, Grace Badges & Collapsible Checkbox Group-By
- **Independent Checkbox Group-By (Both, Either, or Flat) + Collapsible Groups (`Collapse / Expand All`):**
  - **Tab 1 (`To Pay Online`):** `[x] Due Date` and `[x] Payee` checkboxes — supports all 4 combinations with collapsible header bands and group selection checkboxes.
  - **Tab 2 (`For RFP`):** `[x] Date Paid` and `[x] Payee` checkboxes — supports all 4 combinations with collapsible header bands.
- **Custom `-2 Days` Payment-Center Cutoff Due Date:** Automatically computes `Pay-By Date = Due Date - 2 days` for **`MWPV South Luzon Water Corp`**, **`City of San Fernando Water District`**, and **`Teresa Water District`** (used for sorting, grouping, urgency, and badged `-2d cutoff (Bill: <OrigDue>)`).
- **Grace Period Badges:** Displays emerald **`Grace: <Date>`** indicators on `To Pay Online` rows and inside the **View SOA** modal whenever an SOA has a Grace Period.
- **Multi-Month Arrears Consolidation + Auto Add-On Fee SOA Generation (`Code.gs v2.13.3`):**
  - Accounts with 2+ queued months show a 1-click **`N mos queued · Consolidate`** pill; `Mark Paid Online` consolidates them onto the **most current SOA** (`CoveredPeriods`) and marks older months `Consolidated into <Latest Month Year>`.
  - Specified add-on fees (`Transaction Fee`, `Transfer Fee`, `Surcharge`, `Penalties`, `Recon Fee`, `Membership Fee`) automatically create separate `SOA-FEE-...` entries in `SOA` for RFP generation.
  - When `Actual Amount Paid` still differs from `Encoded SOA` (unexplained discrepancy), prompts for a required **Discrepancy Reason** saved to `Payment Remarks`.

---

## v1.22.1 — 2026-12-17 (`Code.gs v2.13.2`)

### Improved — Online Payment Desk UI, Source Fund Tracking, Grouping & Batch Replenishment
- **Tab 1 (`To Pay Online`):**
  - Added **`Group by: Due Date → Payee`** toggle (default ON) with per-Due-Date & per-Payee subtotals and 1-click Payee group selection.
  - Added **Arrears** badges on rows (`Arrears: ₱X`) alongside multi-month consolidation badges.
  - Upgraded **`View SOA`** into a **Split Encoded SOA Details + Attachment Preview Modal** (showing `SOA ID`, `Account No`, `Period`, `Payee`, `Site`, `Developer`, `Cycle From–To`, `Due Date`, `Grace Period`, `Consumption`, `Arrear`, `Current Due`, `Amount Before Due`, `Total Due`, `CoveredPeriods`, live `ScannedBillViewer`, and direct `Mark Paid Online` CTA).
  - Upgraded **`Mark Paid Online`** modal with **per-bill editable `Actual Amount Paid (₱)`** (saved to additive `Actual Amount Paid` column without overwriting encoded SOA `Total Due`; auto-carried into `Create RFP → From Online Payment`), plus dedicated **`Source Fund`** selector (`EO Funds`, `Rej GCash`, `E Louie`, + custom).
- **Tab 2 (`For RFP`):**
  - Renamed from `Paid Online · Awaiting RFP` → **`2. For RFP`**.
  - Added **`Group by: Date Paid → Payee`** toggle (default ON) with per-Date-Paid & per-Payee subtotals, Source Fund filter/badges, and `Actual Paid` vs `Encoded SOA` variance display.
- **Tab 3 (`Fund Liquidation & GL Tracker`):**
  - Added multi-select checkboxes + **`Tag Selected Replenished (N)`** batch action (`Code.gs v2.13.2` batch `deskTagReplenished` + fixed PascalCase `RfpKey` upsert payload).
  - Under-the-hood **`Source Fund`** resolution from linked `Online_Payment` rows, displayed on each RFP row, filterable by Source Fund, and saved to additive **`SourceFund`** column on `Online_Replenishment`.
- **Apps Script (`Code.gs v2.13.1`–`v2.13.2`):** Fixed `deskReadWorkspace` (`readOperationalSheet_`), `deskMarkPaidOnline` (`syncMissingHeaders_` + `Actual Amount Paid` + `Source Fund`), and `deskTagReplenished` / `commitPrfScheduleImport` (`{ items: [...] }` with exact PascalCase header keys).

---

## v1.22.0 — 2026-12-17 (`Code.gs v2.13.0`)

### Added — Online Payment Desk (3-Tab Inside Fork + Admin-Managed Per-PIC Links + `GL_Tracker` Timeline)
- **Standalone Multi-Page Inside Fork (`online-desk.html`, `src/online-desk/OnlinePaymentDeskApp.tsx`, `src/services/onlineDeskService.ts`, `vite.config.ts`):**
  - Compiled & type-checked alongside the Main Portal in one repo (`online-desk.html?k=<token>`, excluded from main SPA `navigateFallbackDenylist`).
  - **Tab 1 — `To Pay Online`:** Urgency-sorted `Queued Online` SOAs, side-by-side `ScannedBillViewer`, multi-month consolidation visibility, and single/multi-bill batch **`Mark Paid Online`** (`Payment Date`, `Transaction Fee`, `Transfer Fee`, `Channel / Source Fund`, `Payment Ref / OR`).
  - **Tab 2 — `Paid Online · Awaiting RFP`:** Left-behind tracker for every Paid Online SOA without an active RFP, showing `Principal`, `Fees`, `Total Paid`, `Days Since Paid` aging badges (`3d+`/`7d+`), and CSV export.
  - **Tab 3 — `Fund Liquidation & GL Tracker`:** Live **Revolving Fund Exposure** (`Paid Online No RFP` + `RFP Awaiting Credit`), `0–3d`/`4–7d`/`8–14d`/`15d+` aging buckets, Online RFPs table with expandable Covered SOAs & append-only **`GL_Tracker`** milestone timeline (with per-stage bottleneck days), **`+ Log GL`**, and 1-click **`Tag Replenished`**.
- **Admin-Managed Per-PIC No-Login Access & Non-Destructive `PRF Schedule` Import (`src/components/OnlineDeskAccessPanel.tsx`, `AdminDashboard.tsx`, `Code.gs v2.13.0`):**
  - Dedicated `Online_Desk_Access` tab in User DB (`1Wxh...YaY`) with per-PIC tokens, role scopes (`online_payer`, `liquidation_gl`, `all`), instant Revoke/Re-activate, Token Rotation, `Last Used` tracking, hard server-side `Code.gs` scope lock, and server-stamped PIC identity in `Audit_Change_Log`.
  - 1-click Dry-Run Preview & Non-Destructive Import from `PRF Schedule` (`PRF To Pay V2`, `Liquidation V2`, `GL_Tracker`) into `Online_Payment` (+6 additive columns), `Online_Replenishment`, and `GL_Tracker` (5 cols). **`PRF_Outbound_Feed` & `opsReadPrfInboundBridge` remain active in parallel** until `PRF Schedule` retires naturally.
- **Seamless Main Portal Carry (`RfpDisbursementWorkbench.tsx`):** `Create RFP → From Online Payment` automatically pre-fills `Payment Date`, `Payment Ref / OR`, `Transaction Fee`, and `Transfer Fee` from native `Online_Payment` rows.

---

## v1.21.0 — 2026-12-16

### Removed — Temporary Previous Advances Audit Checker (Monitored Temporary Registry Item #4)
- Deleted `src/components/TempAdvanceAuditModal.tsx` and removed the temporary `Check Previous Advances [TEMP]` button, modal state, and unused `History` icon import from `src/components/SoaDirectoryView.tsx` (reducing Monitored Temporary Code Registry to **3 active items**).

### Added — Phase 1 Single-Source-of-Truth Cascade-Sync & Data Integrity / Mismatch Checker (Zero `Code.gs` Changes, Zero Data Loss)
- **Automatic Cascade-Sync on SOA Edit (`src/services/billingService.ts` — `updateSoaRecord`):**
  - Editing any bill in **SOA List** or **Bill Intake** now automatically propagates updated authoritative bill metadata (`Account No`, `Year`, `Month`, `Type`, `Payee`/`Biller`, `Site`, `Developer`, `Link`, `From`/`To`, `Due Date`, `Consumption`) to any linked active `Online_Payment` and `RFP_Request` rows in the **same atomic `opsMultiWrite`** — while strictly preserving intentional `Online_Payment` overrides (`Total Due` / `Due Date` / `Amount Before Due` / `Pay Type`) and all RFP/CV disbursement fields.
- **1-Click Data Integrity & Mismatch Checker (`src/services/dataIntegrityService.ts`, `src/components/DataIntegrityModal.tsx`, wired into `RfpDisbursementWorkbench.tsx` & `SoaDirectoryView.tsx`):**
  - Runs instantly in the browser (`< 50 ms`, zero extra RPCs) with a live issue counter badge on the **`Integrity`** toolbar button across 6 categories:
    1. **RFP Batch Disparities:** Pinpoints any single active `RFP No` whose rows have conflicting **`RFP Date`s** (e.g., 2 different RFP dates on the same RFP No), `Pay Type`s, `Developer`s, `CV Number`s, `CV Date`s, or `Expected E-Banking`, with a canonical value picker and **1-click `Unify Batch`** repair.
    2. **SOA ↔ `RFP_Request` Mismatches:** Pinpoints stale copied fields with **1-click `Sync from SOA`** repair.
    3. **SOA ↔ `Online_Payment` Mismatches:** Pinpoints stale copied metadata (excluding intentional overrides) with **1-click `Sync from SOA`** repair.
    4. **Orphaned Records:** Lists `Online_Payment`, `RFP_Request`, or `CV_OR` rows pointing to missing or cancelled `SOA` / `RFP` records.
    5. **Duplicate Active Records:** Flags duplicate `(Account No + Year + Month + Type)` across active `SOA` or `RFP_Request`.
    6. **One-Off / Unregistered Accounts (Monitoring Only):** Lists accounts processed outside `LUT_Accnts` so one-time payments stay monitored cleanly without forcing registration.
  - Includes live search, **Re-scan**, and **Export Integrity CSV**, with all repairs confirmed via `ConfirmModal` and logged to `Audit_Change_Log`.
- **Planned Roadmap Updated:** Promoted **Phase 2 — Lean-Schema Sheet Normalization & One-Off Payments Table** to **Plan #1 (Top Priority, Post-2026 Cutover)** across all sync files.

---

## v1.20.4 — 2026-12-15

### Added — Temporary Previous Advances Audit Checker (Monitored Temporary Registry Item #4)
- **Temporary Audit Button & Modal (`src/components/TempAdvanceAuditModal.tsx`, `src/components/SoaDirectoryView.tsx`):**
  - Added a clearly marked **`Check Previous Advances [TEMP]`** button in **SOA Directory** (registered as **Monitored Temporary / Non-Primary Code Registry Item #4** for clean future removal).
  - Scans all previous advance activity across `SOA`, `RFP_Request`, `CV_OR`, and `Migrated_Bills_2026` across 4 tabs:
    1. **Needs Auto-Process:** Un-RFP'd advance-settled SOAs (`full_advance` / `overpayment_credit`) with live `-ADV` RFP/CV number previews, selective per-row checkboxes, and 1-click **`Auto-Process Selected (N)`**.
    2. **Processed Advances:** Tag-completeness audit verifying `Pay Type = ADVANCE`, `-ADV` RFP No, `-ADV` CV No, `CV_OR!Receipt Type = ADVANCE`, and Due Date alignment, flagging any legacy advance missing tags.
    3. **Deposits & Partial:** Upfront `Advance Payment` deposits and `Partial Advance` SOAs with applied credit and net payable details.
    4. **Legacy 2026 Advances:** Read-only audit of advance rows in `Migrated_Bills_2026`.
  - Includes live search, **Re-scan**, and per-tab **Export CSV**.

### Improved — Automated Before vs. After Due Amount Difference Engine
- **Centralized Calculation Engine (`src/services/billingService.ts` — `computeBeforeAfterDueInfo`):**
  - Automatically computes the exact peso difference (`Total Due − Amount Before Due`), percentage surcharge, date-based status (`referenceDate <= dueDate` → `Before Due`; `referenceDate > dueDate` → `After Due`), and recommended payable amount.
- **Bill Intake & SOA Directory (`SoaProcessingWorkbench.tsx`, `SoaDirectoryView.tsx`):**
  - Displays a live **Before vs. After Due Diff** card (`+₱X.XX / +Y%`, date-based auto-payable preview, and 1-click `+10% After Due` helper) during Bill Intake and SOA Edit.
  - Shows inline `Before: ₱X (+₱Z)` hints in the SOA table, full difference summary in the SOA View modal, and new **`Amount Before Due`** + **`After-Due Diff`** columns in SOA CSV export.
- **Online Payment (`OnlinePaymentWorkbench.tsx`):**
  - Automatically selects **`Amount Before Due`** when queuing on/before the Due Date (or **`After Due`** when past due) on both Inspect and 1-click/bulk Add — applied as a non-destructive `Online_Payment` override so the original `SOA` row remains untouched.
  - Adds live Before/After Due diff controls with 1-click **`Before Due`** / **`After Due`** switches in both Inspect and Edit modals, plus **`Before Due (-₱X)`** / **`Past Due (+₱X)`** alerts on unpaid queued rows.
- **Create RFP (`RfpDisbursementWorkbench.tsx`):**
  - **Regular Cheque RFP:** Auto-resolves default line amount from `RFP Date` vs. `Due Date`, with inline 1-click **`Before`**, **`After`**, and **`Split +₱Z Penalties`** (keeps principal at Before Due and auto-attaches a separate `Penalties` Fee SOA for the exact difference) toggles on selected lines.
  - **Online Liquidation RFP (`Online Payment Receipt & Additional Fees` modal):** Live-compares `Receipt Date` vs. `Due Date`, automatically switches `Billed Amount` when `Receipt Date` crosses `Due Date`, and offers 1-click **`Before Due`**, **`After Due Combined`**, and **`Split +₱Z as Penalties Fee SOA`** controls.

---

## v1.20.3 — 2026-12-15

### Updated — Automatic End-to-End Processing for Advance-Settled Accounts (`-ADV` RFP, `-ADV` CV & `ADVANCE` OR)
- **Auto-Advance Settlement Engine (`src/services/billingService.ts`):**
  - Added `isAutoAdvanceBillingTreatment`, `generateNextAdvanceRfpAndCvNumbers`, `appendSoaWithAutoAdvance`, `autoProcessAdvanceSoas`, and `patchSnapshotAfterAutoAdvance`.
  - Whenever an SOA is fully covered by a prior advance (`full_advance` or `overpayment_credit`), the portal now automatically runs it all the way through **`RFP_Request`** and **`CV_OR`** in a single atomic `opsMultiWrite` round trip:
    - **Unique RFP Number (`-ADV`):** `YYYY-MM-NNNNNNN-ADV` (anchored to the bill's Due Date `YYYY-MM`, globally unique across `RFP_Request`, `CV_OR`, and `Migrated_Bills_2026` without touching Accounting's standard `YYYY-MM-NNNNNNN` sequence).
    - **Unique CV Number (`-ADV`):** `CV-YYYY-MM-NNNNNNN-ADV` (matching sequence, globally unique).
    - **All Generated Dates = Due Date:** `RFP Date`, `CV Date`, `Date Received`, `Payment Date`, and `CV_OR!Receipt Date` all use the bill's `Due Date`.
    - **Tags & Fields:** `RFP_Request` sets `Pay Type = "ADVANCE"`, `Type = "Regular"`, `RFP Status = "Paid"`, `RFP Amount = Total Due` (preserving exact advance credit carryover in Account Ledgers); `CV_OR` writes clean `Receipt Type = "ADVANCE"`.
    - **Outbound Compatibility (`PRF_Outbound_Feed`):** Syncs automatically with `Pay Type = "Regular"` (keeping advance bills out of teammates' `PRF` online payment queue), blank `Expected PRF Replenish`, and populated `RFP No`, `RFP Date`, `RFP Status = Paid`, `CV Helper`, `CV Date`, and `Payment Date`.
- **Bill Intake, Manual SOA & SOA Directory (`SoaProcessingWorkbench.tsx`, `RfpDisbursementWorkbench.tsx`, `SoaDirectoryView.tsx`, `RfpEditModal.tsx`):**
  - Wired automatic end-to-end `-ADV` creation directly into **Bill Intake** (Transfer & Manual), **Create RFP → Manual SOA**, and **SOA Edit** (when an un-RFP'd SOA is updated into an advance-settled bill).
  - Added a one-click **`Auto-Process Advances (N)`** button in **SOA Directory** to retroactively generate `-ADV` RFP + CV + `ADVANCE` OR rows for any previously encoded un-RFP'd advance SOAs in one atomic batch.
  - Added `ADVANCE` to `RfpEditModal` Pay Type options so editing an `-ADV` RFP preserves its payment method tag.

---

## v1.20.2 — 2026-12-15

### Updated — Sync Encoded Cheque SOAs to `PRF_Outbound_Feed` Immediately (Even Without RFP)
- **Outbound Payload Builder (`src/services/billingService.ts` — `buildPrfOutboundFeedPayload`):**
  - Added Stage 3 emission for all active, payable un-RFP'd **Cheque SOAs** (matched by `LUT_Dropdown H:I` recommended pay method `Cheque`/`Cheque-URGENT`/`Check`/`Regular`, or explicitly reassigned via `Moved to Cheque`) as soon as they are encoded in **`SOA`**.
  - Emits them with **`Pay Type = "Regular"`**, blank `RFP No`, and `RFP Amount = Total Due`, prioritizing `Bills` SOAs per `Helper` and letting `Code.gs` stable-row upsert upgrade the exact same row in place once an RFP is later created (zero duplicates or row shifts).
- **Immediate Auto-Sync on SOA Encoding (`src/components/SoaProcessingWorkbench.tsx`, `src/components/RfpDisbursementWorkbench.tsx`):**
  - Wired `autoSyncPrfOutboundFeedSilent` immediately after SOA encode, update, and cancel in **Bill Intake** and after **Manual SOA** creation in **Create RFP**.

---

## v1.20.1 — 2026-12-15

### Updated — Re-Include Cheques in `PRF_Outbound_Feed` Mapped as `Pay Type = "Regular"`
- **Outbound Payload Builder (`src/services/billingService.ts` — `buildPrfOutboundFeedPayload`):**
  - Removed the Cheque/Check exclusion filter so all Regular/Cheque `RFP_Request` rows are synced back into `PRF_Outbound_Feed` alongside Online/PRF rows.
  - Mapped Cheque / Check / Regular RFPs to **`Pay Type = "Regular"`** (never `"Cheque"`, matching `PRF Schedule!IR_RFPReq` conventions) and left `Expected PRF Replenish` blank for `Regular` rows while keeping `+4 business days` for `PRF` rows.
- **Edit RFP Outbound Auto-Sync (`src/components/RfpEditModal.tsx`, `src/components/RfpDisbursementWorkbench.tsx`):**
  - Ensured Edit RFP Details, Add SOA, and Remove SOA mutations automatically trigger `PRF_Outbound_Feed` sync with the live snapshot for **both Regular and Online Liquidation RFPs** (previously skipped Regular RFPs and passed `null` on Add/Remove).
- **Architecture Docs (`SYSTEM_ARCHITECTURE_AND_DATA_FLOW.md`):** Updated outbound feed flow diagrams and notes to reflect `PRF` + `Regular` syncing.

---

## v1.20.0 — 2026-12-15

### Improved — Full Read & Write Speed Optimization (`R1`, `R2`, `W1`, `W2`, `W3` — `Code.gs v2.12.2`) & System Architecture Documentation
- **Extended Session Cache + Core-6 Operational Refresh (`R1`, `W1` — `src/services/billingService.ts`, `AccountsBillersView.tsx`, `TransitoryCutoverWorkbench.tsx`):**
  - Session-cached all 7 slow-changing lookup tabs (`IR_SiteSub`, `LUT_Accnts`, `LUT_AccntUsage`, `LUT_AccntStatus`, `LUT_Billers`, `LUT_Sites`, `LUT_Dropdown`) alongside `Migrated_Bills_2026` (auto-invalidated on Account/Biller writes, Cutover mutations, or `refreshScope: 'full'`).
  - Default operational & post-write refreshes (`refreshScope: 'core'`) now read **only the 6 live operational tabs** (`For_Process`, `SOA`, `RFP_Request`, `CV_OR`, `Online_Payment`, `Online_Replenishment`), cutting refresh payloads by **94%** (`2.86 MB` → **`171 KB`**) and refresh time from **`15.1 s` → `4.5 s`** (**3.4× faster**).
- **2-Phase Progressive Initial Load (`R2` — `billingService.ts`, `OperationsOverview.tsx`):**
  - Initial login fetches the 13 non-migrated tabs first (**~6.1 s** instead of **15.1 s** — **2.5× faster time-to-interactive**), then hydrates `Migrated_Bills_2026` (2.14 MB) silently in the background via `snapshotBus` with zero UI blocking.
- **Optimistic Zero-Wait RFP Edit Patcher (`W2` — `billingService.ts`, `RfpEditModal.tsx`, `RfpDisbursementWorkbench.tsx`):**
  - `updateRfpMetadata` patches the live snapshot in memory immediately after server confirmation (`0 ms` perceived reload), dropping **Edit RFP Details** from ~19 s down to ~3.5–4.5 s.
- **Formula-Free Fast Writes (`W3` — `Code.gs v2.12.2`):**
  - Skipped the redundant `getFormulas()` RPC inside `batchUpdateOperationalRows_` for formula-free tabs (`SOA`, `Online_Payment`, `Online_Replenishment`, `CV_OR`, `LUT_*`), saving ~0.5–1.0 s per write while preserving full formula protection on `RFP_Request`.
- **Complete System Flow Documentation:** Added [SYSTEM_ARCHITECTURE_AND_DATA_FLOW.md](SYSTEM_ARCHITECTURE_AND_DATA_FLOW.md) documenting all 6 spreadsheets, end-to-end data flows, RBAC, and caching.

---

## v1.19.2 — 2026-12-15

### Fixed — Isolate PWA `id`, `scope`, `start_url` & Workbox `cacheId` on GitHub Pages
- **Subpath PWA Isolation (`vite.config.ts`, `.github/workflows/deploy-pages.yml`):**
  - Set `VITE_BASE_PATH="/Utility-Bill-Processing-Portal/"` in the GitHub Pages workflow and locked the production PWA manifest to `id: "/Utility-Bill-Processing-Portal/?app=utility-bill-processing-portal"`, `scope: "/Utility-Bill-Processing-Portal/"`, `start_url: "/Utility-Bill-Processing-Portal/?source=pwa-ubpp"`, and Workbox `cacheId: "utility-bill-processing-portal"` so Edge/Chrome keeps this portal cleanly separated from sibling PWAs hosted on the same `las-pwg.github.io` origin.

---

## v1.19.1 — 2026-12-15

### Improved — Safe PWA Update Toast Prompt (Zero Silent Mid-Edit Reloads)
- **Non-Intrusive Update Toast (`vite.config.ts`, `src/components/PWAInstallButton.tsx`, `src/main.tsx`):**
  - Switched `vite-plugin-pwa` from `registerType: 'autoUpdate'` to `registerType: 'prompt'` so new GitHub Pages deployments never silently reload the browser while a user is encoding an SOA or creating an RFP.
  - Added `PWAUpdatePrompt` (`print:hidden`, checks for updates every 15 minutes) showing a clean bottom-right **"New portal version ready · Refresh"** toast with dismiss (`×`) when an update is ready.
  - Updated `OfflineIndicator` copy to clarify live Google Sheets data is required for reads and saves (no stale offline billing snapshot caching).

---

## v1.19.0 — 2026-12-15

### Added — Installable Progressive Web App (PWA) with Matching Portal App Icons
- **PWA Manifest & Service Worker (`vite.config.ts`, `src/main.tsx`, `index.html`, `tsconfig.json`):**
  - Integrated `vite-plugin-pwa` with `registerType: 'autoUpdate'`, relative manifest URLs (`id: './'`, `start_url: './'`, `scope: './'`) compatible with both GitHub Pages subpaths and AI Studio preview, `display: 'standalone'`, `short_name: 'UtilityBills'`, Workbox static asset + Google Fonts caching, and `devOptions.enabled: true`.
  - Added mobile & iOS Safari PWA meta tags (`theme-color: #0B1222`, `apple-mobile-web-app-capable`, `apple-mobile-web-app-title`, PNG `apple-touch-icon`).
- **Matching Portal Logo App Icons (`public/`):**
  - Rendered crisp PNG app icons directly from the exact portal SVG logo (`public/favicon.svg`): `pwa-192x192.png` (`any`), `pwa-512x512.png` (`any`), `pwa-maskable-512x512.png` (`maskable` with full-bleed `#0B1222` background and safe-zone padding), and `apple-touch-icon.png` (180×180 full-bleed PNG for iOS Safari).
- **In-App Install Prompt & Offline Indicator (`src/hooks/usePWAInstall.ts`, `src/components/PWAInstallButton.tsx`, `TopBar.tsx`, `LoginView.tsx`):**
  - Added an **Install App** button in the top navigation bar (desktop + mobile menu) and sign-in screen that triggers the native install dialog on Chromium/Edge/Android, displays guided Safari instructions on iOS/Mac or non-prompt browsers with the portal logo preview, and hides automatically when launched in standalone installed mode.
  - Added a non-intrusive `OfflineIndicator` banner (`print:hidden`) when browser connectivity drops.

---

## v1.18.4 — 2026-12-14

### Updated — Remove RFP Ledger Print Signatories & Add Date Added Sorting in Online Pay
- **RFP Printable Account Ledger (`src/components/RfpPrintableModal.tsx`):**
  - Removed the `Prepared By` and `Checked By` sign-off footer from the printable 12-Month Account Historical Ledger pages (signatories remain intact on the RFP Cover Slip and Multi-Account Disbursement Summary).
- **Online Payment Workbench (`src/components/OnlinePaymentWorkbench.tsx`):**
  - Added a 1-click **Date Added** sort toggle (`Newest` → `Oldest` → `Default`) right in the **Online Payment List** (added SOAs) toolbar, synced with the `Temp Sort` dropdown and `Date Added` column header, sorting chronologically by parsed ISO date with `rowIndex` tie-breaking so same-day additions stay in exact newest/oldest order.
  - Added a compact sort selector (`Pay Type`, `Date Added (Newest)`, `Date Added (Oldest)`, `Due Date`) to the **Un-RFP'd SOAs** left pane as well.
  - Fixed date-column detection so `Due Date` always sorts chronologically as a date rather than matching the money-column pattern.

---

## v1.18.3 — 2026-12-14

### Updated — Removed `Adv / Bal` from RFP Printable Account Ledger (Reports-Only)
- **RFP Print Window (`src/components/RfpPrintableModal.tsx`):**
  - Removed the `Adv / Bal` column and the `Advances` / `Adv. Bal.` footer items from the printable 12-Month Account Historical Ledger attached to RFPs for a cleaner print layout.
  - Advance/credit activity and running balance remain fully visible inside **Reports → Account Historical Ledger** (`src/components/ReportsView.tsx`).

---

## v1.18.2 — 2026-12-14

### Fixed — `Unsupported opsMultiWrite operation type: append` in Edit RFP → Add SOA & Master Account Creation
- **Edit RFP → Add SOA (`src/services/billingService.ts` — `addSoasToExistingRfp`):**
  - Changed the `opsMultiWrite` operation from `op: 'append'` (`defaultHeaders`) to the supported `op: 'batchAppend'` (`headers: rfpHeaders`) and passed `headers: opHeaders` on linked `Online_Payment` updates, resolving the `Unsupported opsMultiWrite operation type: append` error immediately without needing a `Code.gs` republish.
- **Account Management — Create Account (`src/services/billingService.ts` — `createMasterAccount`):**
  - Audited all remaining `opsMultiWrite` callers and fixed the same payload mismatch in `createMasterAccount` (`type: 'append'` + `record` → `op: 'batchAppend'` + `records: [...]` with `auditMeta`).

---

## v1.18.1 — 2026-12-14

### Added & Fixed — Date Created Filter in SOA & RFP Lists + Print Window Hardening
- **Date Created Filter in SOA List (`src/components/SoaDirectoryView.tsx`, `src/services/billingService.ts`, `src/types/billing.ts`, `src/utils/billingUi.ts`):**
  - Added a **Date Created** range filter (`From` – `To` + 1-click **Today** toggle & clear button, wired into **Reset**) to the SOA Directory filter bar.
  - Added `dateCreated` resolution on `SoaRecord` (reads optional `Date Created` / `Created At` column if present, falling back to normalized `Date Submitted` or `YYYYMMDD` from `SOA ID`, and auto-populates `Date Created` on new SOA writes whenever the live sheet includes that header).
- **Date Created Filter in RFP Lists (`src/components/RfpDisbursementWorkbench.tsx`):**
  - Added a matching **Date Created** range filter (`From` – `To` + 1-click **Today** toggle & clear button, filtering by `RFP Date`) to both **Active RFPs (CV & Releases)** and **Cancelled RFPs**, and included `rfpDate` in keyword search.
- **Print Window Hardening (`src/components/RfpPrintableModal.tsx`, `src/index.css`):**
  - Flattened multi-page attached SOA bill wrappers (`React.Fragment`) and zeroed `.rfp-print-root > *` print margins so consecutive bill scans break cleanly onto individual Letter Portrait pages with no misfired `:last-child` page breaks.
  - Added `matchMedia('print')` protection alongside `afterprint` so selective print jobs do not reset prematurely while a non-blocking print preview is still open, and added `.bg-neutral-700` to `@media print` white-paper contrast rules for Non-Bill SOA table headers.

---

## v1.18.0 — 2026-12-14

### Improved & Cleaned Up — Fast Archive_2026 Sync, `Migrated_Bills_2026` Session Cache, Dependency Cleanup & Redundancy Audit (`Code.gs v2.12.1`)
- **Fixed `Archive_2026` 90s Timeout & Added ~2s Fast Closeout Delta Sync (`P3`, `W1`, `W2` — `Code.gs v2.12.1`, `archiveService.ts`, `TransitoryCutoverWorkbench.tsx`):**
  - Replaced ~10,000 slow `Utilities.computeDigest(MD5)` Java-bridge calls in `computeArchiveRowHash_` with a pure-JS dual 32-bit FNV-1a hash (100× faster in V8).
  - Skipped the 700-column `POWER WATER BILLS!Database` gap scan by default during `Archive_2026` Change Checks (`RFP_Request + CV_OR` only), cutting runtime from >90s timeout down to ~5–8s.
  - Added `archiveSyncCloseoutDelta` endpoint + 1-click **`Sync to Archive_2026 (N)`** button inside **Old DB Closeout Tracker** for ~2s targeted pushing of changed/closed 2027 Portal rows straight into `Archive_2026`.
- **Operational Refresh Speedup (`P4` — `billingService.ts`):**
  - Session-cached `Migrated_Bills_2026` (4,941 rows) separately in `readAllOperationalTabs` so regular operational refreshes skip re-downloading historical rows (~60% smaller/faster), automatically invalidating on `forceRefresh` and Cutover mutations.
- **Redundancy & Dependency Cleanup (`F1`, `F3`, `C1`, `C2`, `C3`, `C4`, `C5`):**
  - **`F1`:** Retired `src/components/LegacyMigrationPanel.tsx` (1,050 lines; shrank `AdminDashboard` bundle by 34 kB).
  - **`F3`:** Removed duplicate inner report tab switcher in `ReportsView.tsx` (TopBar `Reports ▾` dropdown is now the single report selector).
  - **`C1`:** Uninstalled 7 unused npm packages (`firebase`, `@google/genai`, `motion`, `express`, `@types/express`, `dotenv`, `tsx` — **236 transitive packages removed**, 0 vulnerabilities, zero impact on Apps Script sheet links).
  - **`C2`:** Removed dead `sheets_oauth` fallback branch in `readAllOperationalTabs`.
  - **`C3`:** Consolidated shared `formatPeso`, `resolveDeveloperDisplayName`, and `escapeCsvCell` into `src/utils/billingUi.ts`.
  - **`C4` / `C5`:** Updated stale `Migrated_Bills_2025` & `PASSWORD_POLICY_MODE` references in `ANTIGRAVITY_SYNC.md` and `antigravity-sync.json`.
- **Outbound Feed Filter Refinement (`#3`):** Updated `buildPrfOutboundFeedPayload` to include all non-Cheque pay types and **only exclude `Cheque` / `Check`**.

---

## v1.17.0 — 2026-12-14

### Added & Improved — Multi-Page PDF Printing, Stable-Row Online-Only Outbound Feed, 4-Business-Day Replenish Date, Persistent `Checked By`, RFP Editing (3 RBAC Mods + Removed History), SME Type Badges & SOA Arrears Exclusion (`Code.gs v2.12.0`)
- **Multi-Page PDF Attachment Printing (`scripts/google-apps-script/Code.gs v2.12.0`, `src/utils/pdfPageRenderer.ts`, `src/components/RfpPrintableModal.tsx`):**
  - Added read-only `opsFetchDriveFileBase64` (`DriveApp.getFileById`, capped at 15 MB) in `Code.gs v2.12.0` + lazy-loaded `pdfjs-dist` rasterizer so multi-page Google Drive PDF attachments render **all pages** (`Attachment p.1/N`, `p.2/N`, …) cleanly on individual full Letter Portrait print sheets instead of only Page 1 thumbnails. Gracefully falls back to Page 1 thumbnail until `Code.gs v2.12.0` is deployed.
- **Stable-Row In-Place Upsert for `PRF_Outbound_Feed` — Online Payments ONLY (`Code.gs v2.12.0`, `src/services/billingService.ts`):**
  - Rebuilt `syncPrfOutboundFeed_` to perform **stable-row in-place upserts** keyed by `(Helper + RFP No)` / `(Helper with blank RFP No)`: existing rows update at their exact same row index only when changed, brand-new rows append strictly at the bottom, and retired rows are marked `REMOVED` / `Cancel` in place — eliminating row shifts and `IMPORTRANGE` flickering/breakage.
  - Restricted `buildPrfOutboundFeedPayload` strictly to **Online Payments ONLY** (`Pay Type = "PRF"` / Online Liquidation; Cheque rows excluded).
- **`Expected PRF Replenish` = 4 Business Days from RFP Date (`src/services/billingService.ts`):**
  - Added `addBusinessDaysIso(rfpDate, 4)` (skipping Saturdays & Sundays) for `PRF_Outbound_Feed` Column `Expected PRF Replenish` and as the automatic default `Expected Date` in **RFP & CV → Replenishment**.
- **Persistent `Checked By` Across Printable Ledgers, Summary & RFP Cover Slip (`src/components/RfpPrintableModal.tsx`):**
  - Persisted the `Checked By` input in `localStorage` (`ubpp_print_checked_by_v1`) so entered names are remembered across sessions and printed cleanly on the **RFP Cover Slip**, **Multi-Account Summary**, and every **12-Month Account Historical Ledger**.
- **RFP Editing (`Edit Details`, `Add SOA`, `Remove SOA` + Removed History) & 3 Granular RBAC Mods (`src/components/RfpEditModal.tsx`, `RfpDisbursementWorkbench.tsx`, `portal.ts`, `modules.ts`, `App.tsx`, `Code.gs v2.12.0`):**
  - Added 3 granular permissions under `3. RFP & CV` (33 total permissions): **`RFP · Edit Details`** (`rfp_edit_data`), **`RFP · Add SOA`** (`rfp_add_soa`), and **`RFP · Remove SOA`** (`rfp_remove_soa`).
  - Added **`Edit`** modal on active RFPs in **CV & Releases** supporting metadata/amount edits, adding eligible same-Developer & same-Payee SOAs, and removing individual SOAs without deleting rows (stamps `RFP No = "{oldRfpNo}-REMOVED"`, `RFP Status = "Removed from RFP"`, returns the SOA to `Without RFP`, unlocks linked `Online_Payment` back to `Paid`, and displays the full **Removed SOAs History** inside the RFP).
  - Added **`SME Type`** badges (from `LUT_Accnts`) to every SOA row in **Create RFP** (`From SOA` and `From Online Payment`).
- **SOA Creation — Exclude Positive Arrears from `Total Due` (`src/services/billingService.ts`, `src/components/SoaProcessingWorkbench.tsx`):**
  - Positive arrears (`Arrear > 0`, representing a separate prior-month bill) are automatically excluded from `For_Process` prefilled `Total Due` and from the live math check (`Total Due = Current Due`), with an inline reminder to encode the prior unpaid month as its own SOA if missing. Negative arrears (advance/overpayment credits) continue to reduce `Total Due`.

---

## v1.16.1 — 2026-12-13

### Separated Non-Bill SOA Entries in Account Historical Ledger & Printable Ledger
- **Reports → Account Historical Ledger (`src/components/ReportsView.tsx`):**
  - Partitioned ledger history into regular monthly **Utility Bills & Advances** (keeping the Jan–Dec monthly billing & consumption schedule clean and uncluttered) and a dedicated **Non-Bill SOA Entries (Fees, Surcharges & Other Charges)** table directly below it (`Transfer Fee`, `Transaction Fee`, `Recon Fee`, `Membership Fee`, `Surcharge`, `Penalties`, `SD Update`, `LBC`, etc.), complete with SOA ID, RFP/CV/OR details, clickable document link, status color-coding, and a **Non-Bill SOA Subtotal** row.
  - Updated the ledger footer totals bar to clearly break out **Total Bills**, **Non-Bill SOAs**, and **Grand Total** whenever non-bill entries exist, while keeping **Total Requested** and **Total Paid** reconciled across all active rows.
  - Updated CSV export (`Account_Ledger_*.csv`) to include a `Ledger Section` column (`Utility Bill` vs `Non-Bill SOA`) and export both sections cleanly.
- **RFP Printable 12-Month Account Historical Ledger (`src/components/RfpPrintableModal.tsx`):**
  - Fixed a same-month collision where a non-bill SOA (e.g., `Transfer Fee` or `Surcharge`) in the same month as a regular `Bills` entry could overwrite or be overwritten in the 12-month Jan–Dec table.
  - Added a dedicated compact **Non-Bill SOA Entries** sub-table (with subtotal row) beneath each account's 12-Month Utility Bills table whenever non-bill entries exist for that account/year, plus **Non-Bill SOAs** and **Grand Total** in the dark ledger footer bar.
- **Ledger Engine Hardening (`src/services/billingService.ts`):**
  - Updated `buildAccountHistoricalLedger` to sort same-period rows deterministically (`Advance Deposits` → `Regular Bills` → `Non-Bill SOAs`), keep non-bill SOAs from altering `runningAdvanceBalance`, and normalized legacy em-dash placeholder strings.

---

## v1.16.0 — 2026-12-13

### Added — RFP Additional Fees (Auto-Create Fee SOAs), Connected Non-Bill SOA Selector, RFP Format Billed Amount/Fee Filling & Admin Sheet Links
- **Online SOA → RFP Additional Fees & Automatic Fee SOA Creation (`src/components/RfpDisbursementWorkbench.tsx`, `src/services/billingService.ts`, `src/types/billing.ts`):**
  - Moving an Online Payment SOA into an RFP (`From Online Payment`) now asks inside the Receipt popup whether there are any additional fees using checkboxes + specific `₱` amount inputs for **`Transfer Fee`**, **`Transaction Fee`**, **`Recon Fee`**, **`Membership Fee`**, **`Surcharge`**, and **`Penalties`**.
  - On RFP creation, each checked new fee is automatically created as its own separate SOA entry in the **`SOA`** sheet (using `opsMultiWrite` atomically alongside `RFP_Request`, `Online_Payment`, and `CV_OR` — zero `Code.gs` changes!) so it appears individually in **SOA List**, while also writing its linked row in **`RFP_Request`** under the same RFP No so all SOAs are properly tagged and totals match.
- **Connected Non-Bill SOAs Prompt & Combined Total Display in RFP Creation (`src/components/RfpDisbursementWorkbench.tsx`):**
  - Detects existing un-RFP'd non-bill SOAs (`Transfer Fee`, `Transaction Fee`, `Recon Fee`, `Membership Fee`, `Surcharge`, `Penalties`, `SD Update`, `LBC`) connected to the same Account No (including `AccntID`-linked account equivalents) and Billing Period (`Year` + `Month`).
  - When selecting a Regular bill (or Online Payment) that has existing connected non-bill SOAs, prompts with a checkbox selector asking **which connected non-bill SOA(s) to include in the RFP**.
  - Shows each bill + its attached fees as **one combined Total** (`Billed Amount + Fees`) in **Create RFP** (with inline breakdown tags and an `Edit Receipt & Fees` / `Edit Connected Non-Bill SOAs` toggle) while keeping every fee as its own row in **SOA List**.
- **RFP Format Template Filling for `Billed Amount` & `Fee` (`src/components/RfpPrintableModal.tsx`):**
  - Upgraded `renderRfpParticularsFromTemplate` to populate **`Billed Amount`**, **`Fee`** / specific fee types (`Transfer Fee`, `Transaction Fee`, `Recon Fee`, `Membership Fee`, `Surcharge`, `Penalties`), and **`Total Amount`** across both bracketed tokens (`[BILLED AMOUNT]`, `[FEE]`, `[FEES]`, `[TOTAL AMOUNT]`, contextual `[AMOUNT]`) and trailing-colon labels (`BILLED AMOUNT:`, `FEE:`, `FEES:`, `TRANSFER FEE:`, etc.), plus cleanly appending `BILLED AMOUNT:` and `FEE:` lines whenever attached fees exist on templates that omit them.
  - Consolidated primary bill + connected fee rows sharing the same `(Account No + Year + Month)` inside **RFP Cover Slip Particulars** and **Multi-Account Summary** so each bill prints as one combined total with accurate `Billed Amount` and `Fee` breakdown (and deduplicates identical Drive attachments).
- **Admin Console — Direct Google Sheets Links (`src/components/AdminDashboard.tsx`):**
  - Added a **Connected Google Sheets Workbooks** directory inside **Admin Console → Workbooks & Health** with direct **Open Sheet** buttons (`target="_blank" rel="noopener noreferrer"`) and access-role badges (`Read / Write` vs. `Read-Only`) for all 6 spreadsheets used in the portal: **Operational Billing DB (`Utility Bill V2027`)**, **User & Permissions DB**, **Audit & Change Log DB**, **Historical Archive DB**, **Legacy 2026 Source (`POWER WATER BILLS`)**, and **External PRF Schedule**.

---

## v1.15.4 — 2026-12-13

### Fixed — `PRF_Outbound_Feed` Writing & Auto-Sync Reliability (`Code.gs v2.11.1`)
- **Hardened Server-Side Outbound Writer (`scripts/google-apps-script/Code.gs v2.11.1`):**
  - Hardened `syncPrfOutboundFeed_` so it **auto-expands sheet columns/rows** before writing (`insertColumnsAfter` / `insertRowsAfter`, preventing out-of-bounds crashes when `PRF_Outbound_Feed` has fewer than 26 columns or fewer rows than the payload), **removes any stale sheet filter** that could hide written rows, preserves plain-text (`@`) formatting on `Account Number`, `Helper`, `RFP No`, and `CV Helper` (protecting leading zeros), and **writes the full matrix BEFORE clearing trailing rows/columns** so an error can never wipe `PRF_Outbound_Feed` blank.
  - Updated `doGet` health payload to `version: '2.11.1'` with `supportsPrfOutboundFeed: true`.
- **Fixed Dropped Rows & Stale Payloads (`src/services/billingService.ts`):**
  - Fixed **`buildPrfOutboundFeedPayload`** so active RFPs are sorted ahead of cancelled RFPs and deduplicated by `(Helper + RFP No)` instead of only `Helper` (preventing a cancelled RFP from shadowing its active replacement RFP), and added `SOA` fallbacks for `accountNo`, `month`, `year`, `site`, `developer`, `submitted`, `link`, `dateFrom`, `dateTo`, `dueDate`, `consumption`, and `rfpAmount`.
  - Fixed **`patchSnapshotAfterAppendOnlinePayments`** to apply `override.targetMonth` and `override.targetYear` immediately so post-posting auto-sync writes the correct `Month`/`Year`/`Helper`.
- **Serialized, Auto-Retrying & Observable Auto-Sync (`src/services/billingService.ts`, `OnlinePaymentWorkbench.tsx`, `OnlineReplenishmentPanel.tsx`, `RfpDisbursementWorkbench.tsx`, `SoaDirectoryView.tsx`, `TransitoryCutoverWorkbench.tsx`):**
  - Replaced fire-and-forget error-swallowing `autoSyncPrfOutboundFeedSilent` with a **serialized coalescing queue** + **automatic retry (up to 3 attempts with backoff)** on `ScriptLock` contention (`"Another user is saving changes right now"`) or transient network errors, wired into a live status bus (`subscribePrfOutboundSyncStatus`).
  - Persisted the **`Fresh 2027 Only (No Overlap)`** preference in `localStorage` (`ubpp_prf_outbound_exclude_migrated_v1`) shared across **Online Pay**, **RFP & CV → Replenishment**, AND **Auto-Sync**, and added the toggle directly in **Online Pay** (previously hardcoded ON with no toggle).
  - Manual **`Sync Outbound Feed`** / **`Sync PRF_Outbound_Feed`** now force-refreshes the live snapshot before writing, and any error or `0`-row filter exclusion (`Fresh 2027 Only` excluding promoted 2026 rows) surfaces a visible inline alert banner with 1-click **`Include Promoted & Sync Now`** and **`Retry Outbound Sync`** buttons across Online Pay, RFP & CV, and Replenishment.
  - Wired auto-sync into previously missing mutation flows: **`encodeCvOrReceipts`** (`Payment Date`), **`moveOnlinePaymentToCheque`** inside Create RFP, **SOA edit/cancel** when linked to Online Pay or RFP, **2026 Cutover promote/rollback**, Online Pay fallback reload paths, and awaited outbound sync before auto-launching `window.print()` after RFP creation so the print dialog never suspends/aborts the sync request.

---

## v1.15.3 — 2026-12-13

### Hardened — Full App-Wide Official RFP Number Lockout on Print View Open, New SOA Confirmation & Cross-Refresh/Reopen Persistence (Zero `Code.gs` Changes)
- **Immediate Persistent Lock on Opening Draft Print View (`src/utils/pendingRfpLock.ts`, `src/components/RfpDisbursementWorkbench.tsx`, `src/components/RfpPrintableModal.tsx`):**
  - Opening **`Print Packet (Pre-RFP)`** immediately activates a user-scoped persistent lock (`ubpp_pending_rfp_lock_v2` in `localStorage`)—even if the user only views the packet without printing inside the portal—because they may have already generated an RFP in the external RFP system while viewing the details.
  - Closing the Draft Print View (`×` / `Esc`) without saving an official `YYYY-MM-NNNNNNN` RFP Number is always blocked with 3 explicit paths: **`Enter RFP # Now`** (or **`Save RFP … Now`**), **`Back to RFP Form (Stays Locked)`**, or **`No RFP Created — Cancel Draft…`** (requiring explicit confirmation).
- **Lock Out New RFP Creation & Confirm Before Adding New SOAs (`RfpDisbursementWorkbench.tsx`):**
  - While an official RFP Number is pending, switching sub-tabs (`CV & Releases`, `Receipts`, `Replenishment`, `Cancelled`), switching Create Source (`From SOA` ↔ `From Online`), clearing lines, or opening/creating a different RFP are all locked.
  - Trying to add any new SOA/Online Payment row or clicking **`+ Manual SOA`** opens an explicit confirmation modal asking whether they want to discard & start a new RFP (if different Developer/Payee) or confirm the external RFP is still unfinalized before adding another SOA.
- **App-Wide Lockout & Refresh / Tab-Close-Reopen Recovery (`src/App.tsx`, `src/components/PendingRfpLockoutModal.tsx`):**
  - Blocks navigation to all other portal modules (`Overview`, `Bill Intake`, `SOA List`, `Online Pay`, `Accounts`, `Reports`, `Tools`, `Admin`) while an official RFP Number is pending, opening the non-dismissible **`Portal Locked — Official RFP Number Required`** overlay.
  - Persists across browser refresh, closing the tab and reopening later, and even sign-out/re-login on the same browser (with a `beforeunload` warning before closing/refreshing). On reopen, immediately presents the mandatory recovery overlay with **`Resume & Enter Official RFP #`** (auto-opens the Print Window focused on the RFP # box) or an attested **`No RFP Created — Cancel Draft…`** checkbox step, and auto-unlocks automatically if the batch is already found saved in active `RFP_Request`.

---

## v1.15.2 — 2026-12-13

### Hardened — Impossible-to-Forget Official RFP Number Lock After Pre-RFP Printing (Zero `Code.gs` Changes)
- **Strict Save-Before-Print for RFP Cover Slip (`src/components/RfpPrintableModal.tsx`, `src/components/RfpDisbursementWorkbench.tsx`):**
  - Clicking **`Print Everything`** or **`Print RFP Slip Only`** in Draft mode can never print an unsaved RFP Cover Slip. Once a valid, non-duplicate `YYYY-MM-NNNNNNN` RFP Number is entered, those buttons become **`Save & Print Everything`** / **`Save & Print RFP Slip`**, saving the batch to `RFP_Request` first and automatically launching the browser print dialog immediately after save.
- **Hard Close Lock After Pre-RFP Attachment Printing (`RfpPrintableModal.tsx`):**
  - Printing any pre-RFP attachment (Summary, Ledgers, Bill Scans) locks closing the Print Window (`×` becomes **`Save RFP # First`** and `Esc` is blocked) with no casual "close and keep draft" escape hatch. The user must either enter & save the official RFP Number or deliberately confirm **`Discard Printed Packet…`** via `ConfirmModal`.
- **Persistent Pending Printed Packet Recovery & Browser Tab Guard (`RfpDisbursementWorkbench.tsx`):**
  - Persists any printed-but-unsaved pre-RFP packet in `localStorage` (`ubpp_pending_printed_rfp_v1`) and attaches a browser `beforeunload` warning while unsaved.
  - Displays a high-visibility **`Action Required — Printed Packet Pending Official RFP Number`** banner across all `RFP & CV Disbursement` tabs with 1-click **`Resume & Enter RFP #`** (restores the exact draft and re-opens the Print Window focused on the RFP # field), blocks starting/creating another unrelated RFP until resolved, and auto-clears once saved in `RFP_Request`.

---

## v1.15.1 — 2026-12-13

### Improved — Pre-RFP Attachment Printing & Required Official RFP Number Enforcement Inside the Open Print Window (Zero `Code.gs` Changes)
- **Pre-RFP Packet Printing Before External RFP Number Assignment (`src/components/RfpDisbursementWorkbench.tsx`, `src/components/RfpPrintableModal.tsx`):**
  - Supports external RFP number generators that do **not** reserve an RFP number until finalized/saved. Users can now open **`Print Packet (Pre-RFP)`** from **Create RFP** before entering an RFP number and immediately print supporting attachments (**Summary & Ledgers**, **All Attachments**, **Print Without RFP Slip**, **Bill Scans Only**, and individual Summary / Ledger / Bill items).
  - Removed the `'DRAFT-RFP'` placeholder string: blank draft headers show a clean `Pending RFP Number` indicator on screen and leave the Summary RFP No cell blank on paper so pre-printed attachments stay clean.
- **Required Official RFP Number Enforcement While Print Window Is Open (`RfpPrintableModal.tsx`):**
  - Added a screen-only (`rfp-print-hide`) **Official RFP Number & Save Bar** right inside the open Draft Print Window (two-way synced 3-part `YYYY` - `MM` - `7-digit #` input + live status badge + **`Save & Create RFP`** button) that updates the RFP Cover Slip and Summary live without closing or resetting the print preview.
  - **Print-Time Gate:** Clicking **`Print Everything`** or **`Print RFP Slip Only`** before a valid, non-duplicate `YYYY-MM-NNNNNNN` RFP number is entered blocks printing, displays an inline warning banner, and auto-focuses the RFP `#` field inside the open Print Window.
  - **Duplicate Active RFP Number Guard:** Blocks saving or printing the RFP Slip if the entered RFP number already matches an active RFP in `RFP_Request`.
  - **Unsaved-Print Close Guard:** If supporting attachments were printed in Draft mode and the user tries to close (`×` or `Esc`) without saving the RFP number, displays an inline confirmation prompt (**`Enter RFP # Now`** or **`Close & Keep Draft Selected`**) so the RFP is never accidentally left unrecorded.
  - **Seamless Draft → Saved Transition (`ConfirmModal.tsx`, `RfpDisbursementWorkbench.tsx`):** Portaled `ConfirmModal` to `document.body` (`z-[60]`, `rfp-print-hide`) so confirming **`Save & Create RFP`** layers cleanly above the open Print Window and transitions the open preview seamlessly from `Pre-RFP Draft` to `Saved RFP` ready for immediate RFP Cover Slip printing. Also fixed a minor button label typo (`Print RFP Slip Only Only` → `Print RFP Slip Only`).

---

## v1.15.0 — 2026-12-13

### Added — Multi-Year Historical Archive Migration, Moving-Data Change Checker, 2026 Closeout Sweep & On-Demand Historical Reports (`Code.gs v2.11.0`)
- **Dedicated 5th Historical Archive Spreadsheet (`1JFxI__BlBvGBoYdfp6mhghPw1qb19ptO4ENDIM0z4mc`):**
  - Strictly isolated inside `Code.gs v2.11.0` via a dedicated `ARCHIVE_ACTIONS` allowlist pinned exclusively to `HISTORICAL_ARCHIVE_SPREADSHEET_ID`.
  - Organizes historical billing data cleanly with one flat, zero-formula **`Archive_YYYY`** tab per year (`Archive_2022`, `Archive_2023`, `Archive_2024`, `Archive_2025`, `Archive_2026`, etc.) plus a metadata & lock index tab **`_Archive_Manifest`**.
  - Follows the 34-column `MIGRATED_ARCHIVE_HEADERS` format extended with 5 sync/lineage columns (`AccntID`, `Source Origin`, `Record Key`, `Content Hash`, `Last Synced At` = 39 columns total) so multi-year records link continuously across renamed account numbers via permanent `AccntID`.
- **Hybrid Multi-Year Extraction Strategy (`scripts/google-apps-script/Code.gs v2.11.0`):**
  - **Pre-2026 years:** Dynamically scans wide monthly column blocks across `POWER WATER BILLS!Database` (`discoverDatabaseYearBlocks_`) and unpivots them year-by-year in chunked calls (`archiveInspectSources`, `archivePreviewYear`, `archiveCommitYear`) so wide 700+ column sheets never time out.
  - **2026 Hybrid Merge:** Merges `RFP_Request + CV_OR` authoritative detail with `Database` 2026 gaps and cross-checks live `Migrated_Bills_2026` statuses (`Migrated_To_Live` / `Closed_In_Old_DB`) so promoted live 2027 rows never double-count.
- **Moving-Data Change Checker & Delta Sync (`src/components/HistoricalArchiveMigrationPanel.tsx` in Admin Console → Migration & Cleanup):**
  - **1. Discover & Migrate Years:** Inspects legacy `Database`, `RFP_Request`, `Migrated_Bills_2026`, and `_Archive_Manifest`, previews monthly totals checksums & 15 sample rows, commits individual or selected years sequentially, and locks/unlocks individual `Archive_YYYY` tabs (`archiveSetYearLock`).
  - **2. Change Checker & Delta Sync (`archiveCheckChanges` / `archiveApplyDelta`):** Read-only MD5 `Content Hash` + field-level `Before → After` diff classifying rows into **Added**, **Modified**, **Status Updates**, **Removed in Source** (retained safely, never hard-deleted), and **Unchanged**, with **Export Diff CSV** and 1-click **Apply Delta Updates**.
  - **3. 2026 Closeout Sweep (`archiveAuditCloseout2026` / `archiveCloseout2026`):** Audits all remaining un-migrated 2026 bills across `RFP_Request` and `Database`, previews rows pending sweep, requires typed confirmation **`CLOSEOUT 2026 ARCHIVE`**, sweeps un-migrated rows into `Archive_2026` with status `Closed_Unmigrated_2026`, and seals `Archive_2026` as `Closed_Out`.
- **On-Demand Historical Reference & Multi-Year Report Exports (Zero Impact on Daily Operational Speed):**
  - **`Reports → Historical Archive` (`src/components/HistoricalArchiveView.tsx` + `src/services/archiveService.ts`):** Loads `_Archive_Manifest` and selected `Archive_YYYY` tabs strictly on demand with session caching, AccntID/alias-aware smart search, multi-axis filters (Developer, Biller, Site, Month, Status, Hide Live 2027 Promoted / Cancelled), 100-row paginated sticky table, 1-click jump to Account Ledger, **Export Filtered CSV**, and **Export Monthly Summary CSV**.
  - **`Reports → Account Ledger` (`src/components/ReportsView.tsx`):** Added an unobtrusive on-demand **Archive Years** toggle bar (`+ 2025`, `+ 2024`, etc.) merging archived years into Account Directory, Ledger grid, Printable Ledger, and CSV Export with zero double-counting (`mergeMigratedWithArchiveRecords`).
  - **`Reports → CV Report` (`src/components/CvReportPanel.tsx`):** Automatically surfaces archived years from `_Archive_Manifest` in `From Year` / `To Year` selectors and auto-loads matching `Archive_YYYY` tabs on demand when generating multi-year Streetlight CV matrices and CSV exports.
- **30th Granular RBAC Permission (`historical_archive`):**
  - Added `ModuleKey.HistoricalArchive` (`Historical Archive · View & Export`) under `4. Reports & Directories` in `src/types/portal.ts`, `src/config/modules.ts`, `Code.gs v2.11.0`, `TopBar.tsx` (`Reports ▾` dropdown), and `App.tsx`.

---

## v1.14.1 — 2026-12-13

### Fixed — Duplicate Account Lookup Keys & React `<datalist>` Key Warnings (Zero `Code.gs` Changes)
- **Root Cause (`src/services/billingService.ts`):** `fetchBillingWorkspaceSnapshot()` indexed each `LUT_Accnts` master account into `accountLookupMap` under all linked aliases (`linkedNormSet`: primary `AccountNo`, `AccountNoAlt`, and renamed historical numbers), then returned `Array.from(accountLookupMap.values())`, causing accounts with alternate/historical numbers to appear multiple times in `snapshot.accountLookups` with the exact same `accountNo`.
- **Fix:**
  - Deduplicated `snapshot.accountLookups` by normalized `accountNo` (preferring master `LUT_Accnts` records with `accntId`) while preserving all `linkedNormSet` aliases during snapshot parsing.
  - Updated `accountLookupByNorm` in `SoaProcessingWorkbench.tsx` and `SoaDirectoryView.tsx` to index `accountNoAlt` and `linkedAccountNos` so typing an alternate/previous account number still auto-fills Developer, Site, and Payee.
  - Hardened React keys on account `<datalist>` options (`SoaProcessingWorkbench.tsx`, `SoaDirectoryView.tsx`, `RfpDisbursementWorkbench.tsx`) as well as `AccountMigrationPanel.tsx` and `OnlineReplenishmentPanel.tsx` table rows.

---

## v1.14.0 — 2026-12-13

### Added — Streetlights-Only CV Report Matrix, Reports TopBar Dropdown, `cv_report` RBAC Permission & Clean Login Card
- **New `CV Report` (`src/components/CvReportPanel.tsx`, integrated into `ReportsView.tsx`, Zero `Code.gs` Changes):**
  - **Intelligent Streetlights-Only Scoping:** Automatically detects all Streetlight accounts by cross-checking `LUT_Accnts` (`SME Type`, `Group`, `Service Rate`, `Used For`) plus `RFP_Request` and `Migrated_Bills_2026` billing history across all linked account numbers.
  - **Period Range Prompt Before Generating:** Prompts the user to select **From Month/Year** to **To Month/Year** (up to 36 months per run) before building the matrix.
  - **10 Fixed Left Master Columns (Single Sticky Header + Pinned `Account ID` & `Account Number`):** `Account ID` (permanent `AccntID`), `Account Number`, `Account Number Alt`, `Company Name` (full Developer name), `Type` (`POWER`/`WATER`), `Project Code` (Site code), `Service Rate`, `Account Status`, `Active Date`, and `Inactive Date`.
  - **5 Repeating Columns per Month + Snap-to-Cycle Bar:** `{Month}_{Year}` (`{Month}_{Year}_{AccountNumber}`), `RFP Amount`, `RFP No`, `CV No`, and `CV Date` — unified across live `RFP_Request`, `CV_OR`, and non-promoted `Migrated_Bills_2026` rows, with clickable month pills + `Prev Cycle` / `Next Cycle` horizontal snapping and 1-click UTF-8 BOM **Export CSV**.
- **`Reports` Dropdown & Fixed Tab Labels (`src/components/TopBar.tsx`):**
  - Converted **`Reports`** into a TopBar dropdown (`Account Ledger`, `CV Report`) matching **`Tools`**, keeping both **`Reports`** and **`Tools`** fixed to their original tab names when active.
- **Granular RBAC Permission (`cv_report`, 29 Total Permissions):**
  - Added `ModuleKey.CvReport` (`CV Report · Generate & Export`) under `4. Reports & Directories` so `Account Ledger` (`reports`) and `CV Report` (`cv_report`) can be granted or revoked independently.
- **Login Screen Cleanup (`src/components/LoginView.tsx`):**
  - Removed the unused `Mode: Apps Script Bridge (User List)` / `Hide` / `Change URL` panel from the connected login card, leaving a clean single-line `Directory connected` indicator with refresh button.

---

## v1.13.0 — 2026-12-13

### Added & Improved — System Audit Remediation, User-List-Only Login & Workflow Optimizations (`Code.gs v2.10.0`)
- **Cross-Workbook Links & Outbound Feed (`L1`, `L2`, `W1`):**
  - **`Code.gs v2.10.0` (`syncPrfOutboundFeed_`):** Writes clickable `=HYPERLINK(url, "View")` formulas into `PRF_Outbound_Feed` Column J (`Link`) so downstream sheets (`PRF Schedule!IR_RFPReq` and `Bill Sub WebApp Requests!IR_RFPReq`) receive live clickable blue `View` links via bare `IMPORTRANGE` (`L1`).
  - **Unified Outbound Feed (`L2`):** `buildPrfOutboundFeedPayload` now includes **Cheque `RFP_Request` rows** (`Pay Type = "Cheque"`) alongside Online Payment rows so `PRF_Outbound_Feed` serves both `PRF Schedule` (filters `Pay Type = "PRF"`) and `Bill Sub WebApp Requests` (Cheque + Online) without duplicating rows.
  - **Background Auto-Sync (`W1`):** Non-blocking `autoSyncPrfOutboundFeedSilent` (`Fresh 2027 Only` ON) automatically refreshes `PRF_Outbound_Feed` in the background after **Online Pay** posting, **Create RFP**, **Cancel RFP**, and **Record CV** releases.
- **Read/Write Guardrails & Zero-Cost Live Badges (`RW1`, `RW2`, `RW3`):**
  - **Bill Intake Edit Guard (`RW1`):** Wired `canEdit={canEditSoa}` into `SoaProcessingWorkbench` so `Bill Intake · View`-only users cannot save/encode bills or open `Encode Paper Bill`.
  - **Online Pay Row Action Guard (`RW2`):** Guarded row-level **Edit** and **Switch to Cheque** buttons in `OnlinePaymentWorkbench` with `canQueue`.
  - **Zero-Cost Live TopBar Badges (`RW3`):** Added lightweight in-memory pub/sub (`src/utils/snapshotBus.ts`) wired into `storeBillingSnapshotCache` so `TopBar` queue badges (`Bill Intake`, `Online Pay`, `RFP & CV`) update immediately after any mutation across all tabs with zero extra network calls.
- **Performance & Table Scrolling (`P2`, `P3`):**
  - **User-List-Only Login (`P2`):** Removed Google Sign-In (`GoogleSignInButton.tsx`, `googleAuth.ts`) and `firebase/auth` from the Portal. Login is now strictly via the **`Users` sheet (Apps Script Bridge)**, shrinking the initial entry bundle (`dist/assets/index-*.js`) by **~143 kB** (`455 kB` → `311.67 kB`, `93.59 kB` gzip).
  - **Pinned Table Headers & First Columns (`P3`):** Pinned sticky `<thead>` and first `Timestamp` column in `ChangeLogView.tsx` and sticky `<thead>` in `TransitoryCutoverWorkbench.tsx` (joining already-pinned `SoaDirectoryView` & `OnlinePaymentWorkbench`).
- **Workflow UX Improvements (`W2`, `W3`, `W4`, `W5`):**
  - **Overview Deep-Links (`W2`):** Clicking the `Replenishment` KPI card opens `RFP & CV` directly on the `Replenishment` tab; clicking `Open →` on any Priority Due Dates row pre-fills that exact `Account No` in the target workbench.
  - **Old DB Closeout Batch Actions (`W3`):** Sorted `Old DB Closeout` by `Old DB Row #` ascending and added row checkboxes + **`Mark Selected Closed (N)`** batch button.
  - **`Fresh 2027` vs `Migrated` Filter Pills (`W4`):** Added 1-click `All` / `Fresh 2027` / `Migrated` origin filter pills to `SOA List`, `Online Pay`, and `Create RFP`.
  - **Optional Cheque No & Cheque Date (`W5`):** Added optional `Cheque No` and `Cheque Date` fields inside the `Record CV & Cheque` modal (`releaseCvAndCheque` safely appends headers on `RFP_Request` when filled).
- **Parked / Planned for Later (Audit Items Not Implemented Yet):**
  - `P1` (Separate session cache for `Migrated_Bills_2026` — only if performance issues arise later).
  - `P4` (Subset tab reads for `Accounts` / `Change Log`).
  - `W6` (Post-cutover removal of the 4 monitored temporary migration/cutover modules).

---

## v1.12.0 — 2026-12-13

### Added — Operations Overview KPI Dashboard, Pipeline Aging (SOA · Online Pay · RFP) & Live TopBar Queue Badges
- **New `OperationsOverview.tsx` (Replaces `BlankWelcomeView.tsx`, Zero `Code.gs` Changes):**
  - Powered by the existing 45s cached `BillingWorkspaceSnapshot` (lazy-loaded `25.25 kB` chunk, zero extra sheet RPCs) and strictly filtered by all 28 granular `v1.11.0` RBAC permissions (no new `ModuleKey` required).
  - **5 Clickable Pipeline KPI Cards:** `Bill Intake` (pending AI bills + warnings), `SOA Ready` (active un-RFP'd count + `₱` + overdue), `Online Pay` (queued count + `₱` + paid), `RFP & CV Open` (open RFPs + `₱` + awaiting OR), and `Replenishment` (awaiting count + `₱` + unwind alerts).
  - **Conditional Needs Attention Strip:** Clickable alert pills for Overdue SOAs, Due ≤ 3d, Paid Online Awaiting RFP, Cheque Awaiting OR, Replenishment Cancel Alerts, and 2026 Cutover Pending Old DB Closeout.
  - **Pipeline Aging Breakdown (`SOA Aging` · `Online Pay Aging` · `RFP Aging`):** Color-coded `0–3d`, `4–7d`, `8–14d`, and `15d+` count & `₱` buckets, stacked progress bars, and oldest-item age per queue.
  - **Priority Upcoming Due Dates Table + Billing Pulse & My Workspaces:** Top 15 urgent un-RFP'd SOAs with `All Urgent` / `Overdue Only` / `Online` / `Cheque` filters, `Hide Migrated` toggle, `Migrated` + urgency pills, 1-click `Open →`, plus Active Unpaid `₱`, Disbursed/Liquidated `₱`, Active Accounts count, and role-filtered workspace shortcuts.
- **Live TopBar Queue Badges (`src/components/TopBar.tsx`, `src/App.tsx`):**
  - Displays compact live numeric pills on **`Bill Intake`**, **`Online Pay`**, and **`RFP & CV`** (hidden when `0`), synced automatically from the shared snapshot.

---

## v1.11.0 — 2026-12-13

### Added — Granular Action-Level RBAC (28 Permissions in 6 Tab Groups) & Group Quick-Preset Bars (`Code.gs v2.9.5`)
- **Granular Tab-Step Permission Registry (`src/types/portal.ts`, `src/config/modules.ts`, `Code.gs v2.9.5`):**
  - Expanded RBAC to **28 granular permissions** organized into **6 tab-step groups** (with Export CSV bundled into each tab's `View` permission and high-impact actions separated):
    1. **Bill Intake & SOA:** `Bill Intake · View`, `Bill Intake · Encode & Save`, `SOA List · View & Export`, `SOA List · Edit & Cancel`.
    2. **Online Pay:** `Online Pay · View & Export`, `Online Pay · Queue & Override`, `Online Pay · PRF Sync & Outbound`.
    3. **RFP & CV:** `Create RFP · View & Draft Print` (allows reprinting without creating), `Create RFP · Create`, `CV & Releases · View & Print`, `CV & Releases · Record CV`, `CV & Releases · Cancel RFP` *(high-impact)*, `Receipts (OR) · View & Encode`, `Replenishment · View & Verify`, `Replenishment · Tag & Sync`, `Cancelled RFPs · View & Print`.
    4. **Reports & Directories:** `Reports · View, Print & Export`, `Accounts Directory · View`, `Accounts Directory · Manage`, `Billers Directory · View`, `Billers Directory · Manage`.
    5. **Tools & Admin:** `2026 Cutover · Access`, `Activity Log · View & Export`, `Activity Log · Revert` *(Prune stays Administrator-only)*, `Admin · User Directory`, `Admin · Role Defaults` *(Migration/Workbooks/Scripts stay Administrator-only)*.
    6. **Upcoming Modules:** `Meter & Usage Validation`, `Rate & Tariff Computation`.
- **1-Click Group & Global Quick-Preset Bars (`src/components/UserEditorModal.tsx`, `src/components/AdminDashboard.tsx`):**
  - **User Editor Modal:** Added **`All`** / **`View Only`** / **`Level Base`** / **`Remove All`** preset buttons on **every group header** AND globally across all 28 permissions (preserving self-admin lock).
  - **Admin Console → Role Defaults:** Added **`All`** / **`View`** / **`Off`** per-group per-role quick buttons on every group header row.
- **Full End-to-End Enforcement (`App.tsx`, `OnlinePaymentWorkbench.tsx`, `RfpDisbursementWorkbench.tsx`, `OnlineReplenishmentPanel.tsx`, `AccountsBillersView.tsx`, `ChangeLogView.tsx`):**
  - Every sub-tab and action button (`Send to Online Pay`, `Sync PRF / Outbound`, `Create RFP`, `Record CV`, `Cancel RFP`, `Encode OR`, `Tag Replenished`, `Add/Edit Account`, `Add/Edit Biller`, `Revert Change`) strictly honors its granular permission while preserving Print/Reprint for view-only users.

---

## v1.10.4 — 2026-12-13

### Improved — Complete RBAC Module Registry (12 Modules) & Strict Per-Module Access Enforcement (`Code.gs v2.9.4`)
- **Added 4 Missing Dedicated `ModuleKey`s (`src/types/portal.ts`, `src/config/modules.ts`, `Code.gs v2.9.4`):**
  - **`soa_directory`** (`SOA List (Directory)`)
  - **`online_replenishment`** (`Online Replenishment (PRF)`) — independently gates the **RFP & CV → Replenishment** tab (allowing a dedicated Replenishment user without full RFP disbursement access).
  - **`reports`** (`Reports & Account Ledgers`)
  - **`legacy_cutover`** (`2026 Cutover & Old DB Closeout`) — restricted by default to `Administrator` & `SubAdministrator` instead of being exposed to all `Processor` users.
- **Activated `account_ledger` (`Accounts & Billers Directory`):** Marked `availableNow: true` in `PORTAL_MODULES` with updated description reflecting `LUT_Accnts`, `LUT_AccntUsage`, `LUT_AccntStatus`, and `LUT_Billers`.
- **Strict Per-Module Enforcement (`src/App.tsx`, `src/components/RfpDisbursementWorkbench.tsx`):**
  - Removed permissive `||` cascading between `bills_intake`, `payment_batching`, `invoice_approval`, `soa_directory`, `reports`, and `legacy_cutover` so Admin **Role Defaults** and **per-user Added/Removed overrides** are strictly enforced.
  - Added Administrator auto-inheritance safeguard in `computeEffectiveModules()` so Administrators never lose access to newly introduced modules before saving updated `AccessLevelDefaults`.

---

## v1.10.3 — 2026-12-13

### Added — Administrator-Only Activity Log `Prune All` & `Prune Date Range` with 2-Step Confirmation (`Code.gs v2.9.3`)
- **Apps Script (`scripts/google-apps-script/Code.gs` v2.9.3):**
  - Extended `auditPruneLogs` (`pruneAuditLogsAdvanced_`) to support **`mode: 'all'`** (requires `actorRole === 'administrator'` + `confirmPhrase === 'PRUNE ALL'`) and **`mode: 'date_range'`** (requires `actorRole === 'administrator'` + `confirmPhrase === 'PRUNE RANGE'` + inclusive `fromDate`/`toDate` `YYYY-MM-DD`, deleting matching contiguous ranges bottom-up while preserving Row 1 headers), alongside existing `mode: 'retention'` (`>14d`).
- **Activity Log UI (`src/components/ChangeLogView.tsx`, `src/services/auditLogService.ts`):**
  - Restricted strictly to **`Administrator`** access (`canPrune`).
  - Added a dedicated **2-Step Prune Activity Logs** modal (**Step 1:** pick `Prune Date Range (MM-DD-YYYY)`, `Prune All Logs`, or `Expired (>14d)` → **Step 2 Final Confirmation:** explicit warning + required typed phrase `PRUNE RANGE` / `PRUNE ALL` / `PRUNE EXPIRED` before executing).

---

## v1.10.2 — 2026-12-13

### Added — Live `Migrated` Badges, `Completed (CV/OR)` Indicator & 1-Click Formula-Safe Rollback (`Code.gs v2.9.2`)
- **Apps Script Formula-Safe Rollback (`scripts/google-apps-script/Code.gs` v2.9.2):**
  - Added **`opsRollbackPromotedMigrated`** (`rollbackPromotedMigrated_`): cleanly reverses any promoted `MIG-*` row from live **`SOA`** and **`Online_Payment`**, **formula-safely clears** non-formula cells on **`RFP_Request`** (keeping all drag-down formulas intact), cleans orphaned **`CV_OR`** rows only if no other live RFP row references them, resets **`Migrated_Bills_2026!Migration Status`** back to **`Migrated`** (stamping `Migration Notes`), invalidates caches, and writes an `Audit_Change_Log` entry.
- **Visual `Migrated` Badges Across Live Workbenches (`SoaDirectoryView.tsx`, `OnlinePaymentWorkbench.tsx`, `RfpDisbursementWorkbench.tsx`, `billingService.ts`):**
  - Added `isMigratedSoaId()` (`/^MIG-/i`) and rendered a crisp indigo **`Migrated`** badge on promoted 2026 rows across **SOA List**, **Online Pay**, **Create RFP** (Regular & Online), and **CV & Releases** so migrated bills can be processed normally while staying visually distinct from fresh 2027 intake.
- **`Completed (CV/OR)` Indicator & Fallback Rollback (`TransitoryCutoverWorkbench.tsx`):**
  - Added **`Completed (CV/OR)`** green indicator badge & filter pill in **`2026 Cutover → Old DB Closeout`** when CV, OR, or Replenishment is completed (while preserving manual promotion & Old DB Closeout control).
  - Added **`Rollback to Cutover`** fallback button with confirmation guardrail (explicitly warning if CV/OR is already recorded).
  - Also includes the **`2026 Cutover`** Date Range filter (`Due Date` / `RFP Date` / `Date Submitted`, `MM-DD-YYYY`) and **`Exclude Sent to Sandbox`** toggle.

---

## v1.10.1 — 2026-12-13

### Improved — `Migrated_Bills_2026` Rename, Zero-Overlap `PRF_Outbound_Feed` & Dedicated Old DB Closeout Tracker (`Code.gs v2.9.1`)
- **Archive Tab Renamed (`Migrated_Bills_2025` → `Migrated_Bills_2026`):**
  - Renamed all code, UI, and script references to **`Migrated_Bills_2026`** to reflect that only 2026 historical bills were migrated (no 2025 data).
  - Added graceful fallback in `Code.gs` (`v2.9.1`) so reads and closeout updates automatically fall back to `Migrated_Bills_2025` until you rename the tab in `Utility Bill V2027` (zero downtime).
- **Overlap-Free `PRF_Outbound_Feed` (`src/services/billingService.ts`, `OnlinePaymentWorkbench.tsx`, `OnlineReplenishmentPanel.tsx`):**
  - `buildPrfOutboundFeedPayload` now defaults to **`excludeMigratedToLive: true` (`Fresh 2027 Only`)**, automatically excluding promoted 2026 rows (`Migrated_To_Live` / `Closed_In_Old_DB`, AccntID-aware + stamped SOA ID) from `PRF_Outbound_Feed`.
  - Guarantees **zero duplicate rows** when `PRF Schedule` uses `VSTACK(POWER WATER BILLS, PRF_Outbound_Feed)` during parallel cutover, with an optional **`Fresh 2027 Only (No Overlap)`** checkbox on **RFP & CV → Replenishment** and exact excluded counts shown in sync notices.
- **Dedicated `Old DB Closeout` Tracker (`src/components/TransitoryCutoverWorkbench.tsx`, `src/services/billingService.ts`, `Code.gs v2.9.1`):**
  - Upgraded the 5th tab of **`2026 Cutover`** into **`Old DB Closeout`** (`buildOldDbCloseoutRows` + `opsSetMigratedCloseoutStatus`).
  - Lists every promoted 2026 row with its **exact Old DB Row #**, Account No, Period, Biller/Site/Developer, and **Old DB Snapshot** side-by-side with **2027 Live Stage & Exact Changed Fields** (`RFP No`, `RFP Date`, `Pay Type`, `RFP Amt`, `CV No`, `CV Date`, `OR/Receipts`, `Replenished`, `RFP Cancelled`).
  - Includes filter pills (`Pending Old DB Update`, `Has New 2027 Changes`, `Closed in Old DB`, `All Promoted`), search, **`Export Closeout CSV`**, and one-click **`Mark Closed in Old DB`** / **`Reopen`** (`Closed_In_Old_DB` ↔ `Migrated_To_Live`, audited in `Audit_Change_Log` and kept excluded from double-counting).

---

## v1.10.0 — 2026-12-13

### Added — Bidirectional Compatibility Adapter for `PRF Schedule` (`Code.gs v2.9.0`)
- **Strict Zero-Write Isolation on External `PRF Schedule` (`1M321Iz_6KMhUMzGKlWAu8fvIPeH3um3i3oH61SbA1bI`):**
  - The external `PRF Schedule` workbook is **never modified**; all inbound reads are strictly read-only, and all outbound/replenishment persistence lives inside `Utility Bill V2027` (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`).
- **Apps Script Backend (`scripts/google-apps-script/Code.gs` v2.9.0):**
  - Removed temporary Monitored Item #5 (`opsInspectPrfWorkbook` / `inspectPrfTaggingWorkbook_`).
  - Added **`opsReadPrfInboundBridge`** (strictly read-only on `1M321Iz...`): reads `PRF To Pay V2`, `For RFP V2` (capturing `Amount`, `Transaction Fee`, `Transfer Fees`, `Total`, `Channel`, `Source Fund`, `Date Paid`), and `Liquidation V2` (`Date Received` replenishment tagging).
  - Added **`opsSyncPrfOutboundFeed`**: materializes **`PRF_Outbound_Feed`** (`A:Z`, 26 columns) in `Utility Bill V2027` matching `IR_RFPReq` column-for-column (`Col D = Helper {Month}_{Year}_{AccountNo}`, `Col P = "PRF"`, `Col U = "Cancel"`, `Col V = CV Helper {Developer}-{RFP No}`, `Col W = CV Date` kept blank until CV release so replenishment credited before CV release stays visible). Allows `PRF Schedule` to self-update via `IMPORTRANGE`.
  - Added **`opsUpsertOnlineReplenishment`**: persists replenishment & 2-level RFP verification records in **`Online_Replenishment`** (`A:Q`, 17 columns) keyed by `Developer-RFPNo`, auto-creating the tab, invalidating caches, and logging to `Audit_Change_Log`.
- **Online Pay Latest Attachment Review & Multi-Month Consolidation (`src/components/OnlinePaymentWorkbench.tsx`, `src/types/billing.ts`, `src/services/billingService.ts`):**
  - **Latest Actual Bill Scan Auto-Resolver:** Opening **Inspect / Override** automatically resolves and previews the **latest actual bill scan** across all linked filed requests (`SOA` + `For_Process`) for that `AccntID`, with a clickable **Filed Scans** switcher strip.
  - **1-Click Multi-Month Consolidation & Single-Scan Multi-Month Override:** Added **Consolidate N Unpaid Months (Latest Due)** (summing unpaid `Total Due`, adopting the latest billing month & latest Due Date) plus manual **Target Billing Month / Year** and **`CoveredPeriods`** overrides for single multi-month scans (2, 3, or 4+ months) filed under an earlier month — all non-destructive to the original `SOA` row.
  - Added **`Sync PRF (Read-Only)`** and **`Sync Outbound Feed`** controls in the Online Pay toolbar.
- **Two-Level RFP Verification & Independent Replenishment Tracking (`src/components/OnlineReplenishmentPanel.tsx`, `src/components/RfpDisbursementWorkbench.tsx`):**
  - Added **`Replenishment`** tab under **RFP & CV** with filter pills (`All`, `For Replenishment`, `Replenished`, `Variances / Unpaid Lines`).
  - **Level 1 (`Month_Year_AccountNo`, AccntID-aware):** Expandable line-by-line audit confirming every account + billing period in the RFP was actually paid online, showing `Principal`, `Tx + Transfer Fees`, `Paid Date`, `Channel`, and read-only `Source Fund`.
  - **Level 2 (Totals):** Compares `Sum(Online Paid Principal + Tx/Transfer Fees)` vs. `RFP Total Amount` per `Developer-RFPNo` and flags variances.
  - **Independent CV vs. Replenishment & Cancel Unwind:** Tracks **CV Status** (`Awaiting CV` / `CV Released`) independently of **Replenishment Status** (`For Replenishment` / `Replenished` / `Cancelled (RFP Voided)` / `Alert (Cancelled After Replenished)`), supporting replenishment credited *before* CV release and surfacing explicit unwind alerts if a replenished RFP is later cancelled.

---

## v1.9.1 — 2026-12-12

### Cleaned & Optimized — Codebase Audit Cleanup (#5–#10), Strict Password Policy & 82% Admin Bundle Reduction (`Code.gs v2.8.6`)
- **Removed Selected Non-Primary / Diagnostic Code:**
  - **#5 (`Code.gs v2.8.6`):** Removed one-off Apps Script diagnostic helpers (`testInspectOperationalSheet`, `analyzeLutDropdownColKtoO`, `testBenchmarkSoaSync`, `opsInspectLutKtoO`, `inspectLutDropdownRange_`).
  - **#6:** Removed `src/components/OperationalSheetInspector.tsx` from Admin Console → `Workbooks & Health`.
  - **#7:** Removed superseded Node CLI scripts (`scripts/sheets-db.mjs`, `scripts/hash-password.mjs`) and their viewer tabs in `AdminDashboard.tsx`.
  - **#8:** Deleted unused untracked `package-lock.json` (repo tracks `bun.lock`).
  - **#9 (`src/utils/crypto.ts`):** Restored production **`PASSWORD_POLICY_MODE = 'strict'`** (8+ chars with uppercase, lowercase, number, and symbol).
  - **#10 (`src/types/billing.ts`, `src/services/billingService.ts`, `src/components/AccountsBillersView.tsx`):** Removed dead `block` & `lot` fields after `LUT_Accnts` moved to 14 columns (`Col G = SME Type`, relocation `Location` in `LUT_AccntUsage`).
- **Bundle Optimization (`src/components/AdminDashboard.tsx`):**
  - Converted static `?raw` import of `Code.gs` & `README.md` into on-demand dynamic `import()` when opening **Scripts & Tools**, slashing `AdminDashboard` from **`618.58 kB` → `108.66 kB`** (`22.15 kB` gzip, **-82%**) with zero Vite chunk-size warnings.
- **Monitored Code Registry Added:** Persisted the 4 remaining temporary migration/cutover items (#1–#4) in `PATCH_NOTES.md`, `ANTIGRAVITY_SYNC.md`, and `antigravity-sync.json` for tracked future removal.

---

## v1.9.0 — 2026-12-12

### Added — Effective-Dated Account Management (`LUT_Accnts`, `LUT_AccntUsage`, `LUT_AccntStatus`), Biller Management (`LUT_Billers`) & 4-Stage Migration Wizard (`Code.gs v2.8.5`)
- **Unified Apps Script Bridge (`scripts/google-apps-script/Code.gs` v2.8.5):**
  - Added `LUT_Billers` and `LUT_AccntStatus` to 300s `ScriptCache` lookup caching and enabled controlled audited writes on `LUT_Billers`, `LUT_Accnts`, `LUT_AccntUsage`, and `LUT_AccntStatus` (while keeping `For_Process`, `Migrated_Bills_2025`, `LUT_Sites`, `LUT_Dropdown`, and `IR_SiteSub` strictly read-only).
  - Finalized 14-column `LUT_Accnts` (`A:N`): `Site` (Col F) strictly selects from `LUT_Sites`, Col G is **`SME Type`** (`SME COMPANY USE ELECTRICITY`, `SME COMPANY USE WATER`, `SME STREETLIGHTS` — matching RFP formats without `EXPENSE AT`), and redundant `Block`/`Lot` columns are removed (service relocation `Location` is tracked chronologically in `LUT_AccntUsage`).
  - Added 4-stage Account & Biller Migration actions: `opsInspectAccountMigration` (read-only 4-bucket reconciliation across `POWER WATER BILLS` `Database` + 2026 `RFP_Request`, cross-referenced with `Migrated_Bills_2025` `SOA_BILL` & `isLikelyNonSoaFeeRow_` so non-account fee/error rows are excluded, carrying `Database` Col I `Blk & lot` as `Location`), `opsStageAccountMigration` (isolated `_Stage_LUT_*` tabs), `opsCommitAccountMigration` (requires `"COMMIT ACCOUNTS"`, auto-creates `LUT_Billers`, non-destructively appends `Location` to `LUT_AccntUsage` and `AccntID | Remarks | User` to `LUT_AccntStatus`, invalidates cache, writes `Audit_Change_Log`), and `opsClearAccountMigrationStage`.
- **Effective-Dated Account Resolution & AccntID-Aware Unified History (`src/types/billing.ts`, `src/services/billingService.ts`):**
  - Groups `LUT_Accnts` snapshots by permanent continuous `AccntID` (`ACC-0001`, `ACC-0002`, ...) with `POWER` / `WATER` utility types, resolves latest `LUT_AccntUsage` (`Used For`) and rolling `LUT_AccntStatus` by effective `Date`, and computes **adaptive due-day cadence** dynamically from actual submitted bills (`SOA`, `For_Process`, `Migrated_Bills_2025`).
  - Builds `accountEquivalenceMap` across all current and historical `AccountNo` / `AccountNoAlt` values sharing the same `AccntID` so **Reports → Account Historical Ledger**, **RFP Attachment Ledgers**, and **SOA Duplicate Checks** automatically unify old & new account numbers with zero broken history.
  - Parses **`LUT_Billers`** (`BillerID`, `BillerCode`, `BillerName`, `LegalPayeeName`, `UtilityType`, `DefaultPayType`, `DefaultRfpFormat`, `Aliases`, `PaymentNotes`, `Status`) to power Pay Method recommendations across canonical names and OCR aliases, keeping `LUT_Dropdown!H:I` as an automatic fallback.
- **New Top-Level `Accounts` Workspace (`src/components/AccountsBillersView.tsx`, `TopBar.tsx`, `App.tsx`, `ReportsView.tsx`):**
  - **Accounts Directory:** Search across `AccntID`, current or old `AccountNo`, `CAN`, `Biller`, `Site`, and `Used For`; filter by `Status`, `POWER`/`WATER`, `Developer`, and `Has Account# Change`; inspect linked account numbers, adaptive cadence, effective-dated **Usage History**, and **Rolling Status** timelines; **Edit Profile**, **Change Account Number** (appending a dated row under the same `AccntID`), or jump directly to **Unified Ledger** in `ReportsView`.
  - **Billers Directory (`LUT_Billers`):** Searchable canonical biller list with live active account counts and an Add/Edit panel for codes, legal payee names, default pay methods, RFP formats, OCR aliases, and payment notes.
- **4-Stage Account & Biller Migration Wizard (`src/components/AccountMigrationPanel.tsx`, `AdminDashboard.tsx`):**
  - Mounted in **Admin Console → Migration & Cleanup**: Stage 1 Read-Only Discovery → Stage 2 Interactive Bucket Review (`Matched Working`, `RFP-Only / Possible Renamed` with link-to-existing-`AccntID` selector, `Database-Only Historical`, `Biller Normalization`) → Stage 3 Dry-Run Staging (`_Stage_LUT_*`) → Stage 4 Atomic Commit (`COMMIT ACCOUNTS`).

---

## v1.8.8 — 2026-12-12

### Added — Switchable `Warm Studio` Theme File (`warm` / `classic`) & Intuitive Action-First Button Labels
- **Dedicated Reversible Theme Architecture (`src/themes/themeRegistry.ts`, `src/themes/warmTheme.css`, `src/index.css`, `src/App.tsx`):**
  - Packaged the warm SaaS redesign into a dedicated, non-destructive theme file (`src/themes/warmTheme.css`) activated via `html.theme-warm` and persisted in `localStorage` (`ubpp_visual_theme_v1`), defaulting to **`Warm Studio`** while preserving 100% instant rollback to **`Classic Slate`** (original cool slate & royal blue) with zero page reload.
  - **Warm Light Mode (`html.theme-warm:not(.dark)`):** Soft warm alabaster canvas (`#FAF8F5`), crisp white cards (`#FFFFFF`) with warm stone borders (`#E7E2DA`), warm charcoal typography (`#1C1917` / `#57534E`), and warm terracotta primary accent (`#C86428`).
  - **Warm Dark Mode (`html.theme-warm.dark`):** Deep warm espresso-charcoal canvas (`#171513`), elevated dark stone cards (`#211E1B`) with warm borders (`#35302B`), warm cream text (`#F5F2EC` / `#A8A29E`), and warm copper-terracotta primary accent (`#E07A3E`).
  - **Original `PortalLogo` Colors Preserved & Enlarged Header Brand Lockup:** Kept the original emerald/teal/blue `PortalLogo` icon colors intact across both Warm and Classic themes (adapting only the logo tile background/border to the surface), enlarged the header icon (`h-9 w-9 sm:h-10 sm:w-10`) and title (`text-base sm:text-lg`), and renamed the header lockup to **`Utility Bills Processing`**.
  - **Dedicated TopBar Appearance Selector:** Separated **Appearance** (`Light` / `Dark`) and **Color Theme** (`Warm` / `Classic`) out of the User Profile dropdown into their own dedicated TopBar selector button (alongside the `Warm` / `Classic` pill on `LoginView`).
  - **Theme-Following Screen Print Views + Forced White-Paper `@media print`:** On screen, the Reports Account Historical Ledger (`.report-print-sheet`) and Print Window sheets (`.letter-print-page`, excluding scanned bill image sheets) follow the active UI theme (Warm Light, Warm Dark, Classic Light, Classic Dark) with crisp outer form framing, full vertical/horizontal table grid borders, and alternating zebra-striped rows (`.report-row-alt`), while **`@media print`** strictly enforces standard white paper mode (`#ffffff` background, crisp charcoal headers & dark ink) for all physical/PDF printouts.
  - **Corrected Corporate Developer Names in RFP Printing & Reports (`RfpPrintableModal.tsx`, `ReportsView.tsx`):** Standardized all three developer codes using the full word **`CORPORATION`** (matching the saved sample RFP format): `TNADC` → **`THE NEW APEC DEVELOPMENT CORPORATION`**, `CDC` → **`CUMBERLAND DEVELOPMENT CORPORATION`**, and `ALC` → **`AMANALAND CORPORATION`** (plus matching title-case display names in Account Ledger headers).
  - **Widened Workspace Panes & Comfortable Sizing:** Expanded desktop container width (`max-w-[1680px]`), widened left queue panels in SOA Intake, Online Payment, and Reports, widened 3-part RFP Number inputs, and standardized comfortable input heights (`min-height: 2.2rem`) to match the updated typography.
- **Intuitive Action-First Navigation & Button Labels (`TopBar.tsx`, `BlankWelcomeView.tsx`, `SoaProcessingWorkbench.tsx`, `OnlinePaymentWorkbench.tsx`, `RfpDisbursementWorkbench.tsx`, `RfpPrintableModal.tsx`):**
  - TopBar links refined to **`Bill Intake`**, **`SOA List`**, **`Online Pay`**, **`RFP & CV`**, **`Reports`**, and **`Tools ▾`** (`2026 Cutover`, `Activity Log`, `Admin Console`).
  - Replaced technical button labels with clear verb+object actions across workbenches: **`Save Bill & Open Next`**, **`Encode Paper Bill`**, **`Set as ₱0 Bill`**, **`Send to Online Pay`**, **`Review & Edit`**, **`Switch to Cheque`**, **`Create RFP` / `CV & Releases` / `Receipts (OR)` / `Cancelled`**, **`Print Packet`**, **`Record CV & Cheque`**, **`Record CV (Liquidated)`**, and Print Window controls (**`Print Everything`**, **`Print Summary & Ledgers`**, **`Print Bill Scans Only`**, **`Print Without RFP Slip`**, **`Print RFP Slip Only`**, **`Customize Fields`**).

---

## v1.8.7 — 2026-12-11

### Added — End-to-End Advance Payment, Credit Carryover, Zero-Bill & Universal Ledger Advance Tracking
- **Full 5-Case Billing Treatment Engine (`src/types/billing.ts`, `src/services/billingService.ts`):**
  - Added `'Advance Payment'` to active SOA Transaction Types (automatically appended alongside `LUT_Dropdown!A`) and implemented `classifySoaBillingTreatment()` + `computeAccountAdvanceSummary()` with accounting-parenthesis parsing (`(2,000.00)` → `-2000.00`) and clean negative peso formatting (`-₱2,000.00`).
  - Supports all 4 SOA scenarios plus upfront **Advance Payment** deposits with zero `Code.gs` schema changes:
    - **Upfront Advance Payment (`Type = "Advance Payment"`):** Proceeds normally through Online Payment / RFP and credits `+₱X` to the account's running advance balance.
    - **a. Partial Advance (`Current > 0`, negative `Arrear`/credit, net `Total Due > 0`):** Proceeds normally into Online Payment / RFP at the net `Total Due` with inline `Partial Adv. (-₱X)` cues.
    - **b. Full Advance (`Current > 0`, negative `Arrear`/credit, net `Total Due = 0`):** Auto-closes at `SOA` as **`Settled via Advance`** (`requiresDisbursement = false`), bypassing Online Payment and RFP creation queues.
    - **c. Overpayment / Credit Carryover (`Total Due < 0`):** Auto-closes at `SOA` as **`Credit Carryover`**, preserving the remaining credit in the account pool and surfacing a one-click **`Apply -₱X as Arrear`** banner on the next SOA for that account.
    - **d. Complete Zero Bill (`Current = 0`, `Arrear = 0`, `Total Due = 0`):** Auto-closes at `SOA` as **`Zero Bill`** with a one-click **`Set Zero Bill (₱0)`** button in SOA Intake, bypassing Online Payment / RFP queues while keeping duplicate protection and ledger month continuity intact.
- **SOA Intake, SOA Directory, Online Payment & RFP Queue Guards (`SoaProcessingWorkbench.tsx`, `SoaDirectoryView.tsx`, `OnlinePaymentWorkbench.tsx`, `RfpDisbursementWorkbench.tsx`):**
  - `SoaProcessingWorkbench` displays a live **Available Advance / Credit Balance** banner with one-click credit application, **`Set Zero Bill (₱0)`** shortcut, live **Billing Treatment Preview** callout, and treatment summary lines in `ConfirmModal`.
  - `SoaDirectoryView` adds **`Advance / Credit`** and **`Zero Bill`** filter pills, badges for `Settled via Advance`, `Credit Carryover`, and `Zero Bill`, and suppresses overdue urgency pills on auto-closed SOAs.
  - `OnlinePaymentWorkbench` and `RfpDisbursementWorkbench` automatically exclude `!requiresDisbursement` (`Settled via Advance`, `Credit Carryover`, `Zero Bill`) SOAs and annotate `Partial Adv.` / `Advance Deposit` rows.
- **Universal Advance Tracking Across ALL Ledgers (`ReportsView.tsx`, `RfpPrintableModal.tsx`):**
  - **Reports → Account Historical Ledger (`ReportsView.tsx`):** Added **`Adv. / Credit`** (`+₱X` deposit, `-₱X` applied, `Cr. ₱X`, `Zero`) and chronological **`Adv. Bal.`** columns, **`Total Advances`**, **`Adv. Applied`**, and **`Remaining Credit`** in the charcoal footer bar, an `Adv` indicator on accounts with advance activity in the left directory, and full advance/arrear/treatment columns in **Export CSV**.
  - **Printable RFP Attachment 12-Month Account Historical Ledger (`RfpPrintableModal.tsx`):** Preserves same-month `Advance Payment` deposits alongside regular bills, adds a compact **`Adv / Bal`** column (`text-[8px]`) preserving Smart Print 2-up half-page fit, maps `ADV. SETTLED` / `CREDIT BAL.` / `ZERO BILL` status labels, and prints **`Advances`** & **`Adv. Bal.`** in the ledger footer bar.
- **Hotfix (`scripts/google-apps-script/Code.gs` v2.7.1):** Fixed `Range.clearContents` → `Range.clearContent()` in `opsWipeOperationalTestData` and `clearTransitorySandbox_` so wiping non-formula sheets and `_Transitory_*` sandbox rows runs cleanly in Apps Script.
- **Verified Live Pre-Cutover Cleanup (`2026-12-11`):** Deployed `Code.gs v2.7.1` and executed **Wipe Operational Test Data (Formula-Safe)** cleanly — **42 test rows cleared** (`SOA: 11`, `Online_Payment: 6`, `RFP_Request: 19 [formulas preserved]`, `CV_OR: 6`), leaving all 4 operational tabs ready at Row 2 while `Migrated_Bills_2025` (4,941 historical rows), `For_Process`, `LUT_*`, `IR_SiteSub`, and `Users` remain intact.

---

## v1.8.6 — 2026-12-11

### Improved — Streamlined Top Bar Navigation & Reorganized Admin Console (`TopBar.tsx`, `AdminDashboard.tsx`, `App.tsx`)
- **Decluttered Top Bar (`src/components/TopBar.tsx`):**
  - Replaced 10 crowded top-level navigation links + separate `Dark/Light` and `Sign Out` buttons with a clean 3-zone header:
    - **Left:** Compact `Utility Bills` brand lockup (clicks back to Home Overview).
    - **Center:** 5 focused daily billing pipeline links (`SOA Intake`, `SOA`, `Online`, `RFP & CV`, `Reports`) plus a single **`Manage ▾`** dropdown for secondary & admin tools (`Legacy Cutover`, `Change Log`, `Admin`) that reflects the active route name when selected.
    - **Right:** Single compact **User Profile dropdown** (initials + first name) housing **Home Overview**, **Change Password**, **Appearance (Light / Dark)**, and **Sign Out**, plus a responsive mobile navigation drawer on small screens.
- **Reorganized Admin Console (`src/components/AdminDashboard.tsx`):**
  - Replaced the 3-tab layout (where `Database & Scripts` stacked 5 unrelated panels vertically) with a structured **left-sidebar Admin Console** (with horizontal pill tabs on smaller screens) split into **5 focused sections** across 3 groups:
    - **Access & People:** `User Directory` (with user summary KPIs and contextual `Sync Sheet` / `Add User` actions) & `Role Defaults` (`AccessLevelDefaults` matrix).
    - **Data & Migration:** `Migration & Cleanup` (Legacy 2026 migration, isolated archive wipe, formula-safe operational test data wipe + direct `Go to Legacy Cutover` jump) & `Workbooks & Health` (User DB target/schema init + Operational Billing Workbook Inspector).
    - **System & Developer:** `Scripts & Tools` (`Code.gs v2.7.0` / CLI scripts viewer with Copy/Download in the header, PBKDF2-SHA256 hash generator, and sync manifest reference).

---

## v1.8.5 — 2026-12-11

### Added — Temporary Legacy Cutover Workbench, Isolated `_Transitory_*` Sandbox & Formula-Safe Operational Test Wipe (`Code.gs v2.7.0`)
- **Formula-Safe Operational Test Data Wipe (`scripts/google-apps-script/Code.gs`, `src/services/billingService.ts`, `src/components/LegacyMigrationPanel.tsx`):**
  - Added `opsWipeOperationalTestData` / `wipeOperationalTestDataSafe()` under **Admin Dashboard → Database & Scripts** (Administrator-only, requires typed `"WIPE TEST DATA"` phrase + `ConfirmModal`).
  - Selectively wipes test entries in live **`SOA`**, **`Online_Payment`**, **`RFP_Request`**, and **`CV_OR`** while preserving Row 1 headers, sheet tabs, and **every formula cell** (protecting `RFP_Request`'s 1,000-row formula grid). Never touches `For_Process`, `Migrated_Bills_2025` data rows, `LUT_*`, `IR_SiteSub`, or `Users`.
  - Includes optional checkboxes to clear `_Transitory_*` sandbox rows and/or revert any `Migrated_To_Live` test tags back to `Proceeded` in `Migrated_Bills_2025`.
- **Temporary `Legacy Cutover` Portal Tab (`src/components/TransitoryCutoverWorkbench.tsx`, `src/components/TopBar.tsx`, `src/App.tsx`, `src/components/BlankWelcomeView.tsx`):**
  - Added a dedicated temporary top-level **`Legacy Cutover`** workspace (`route: 'legacy_cutover'`) scanning all active `Migrated_Bills_2025` rows (excluding `Cancelled` and `Duplicate_Superseded`) into the 3 open transitory queues:
    - **a. No RFP (`no_rfp`):** Regular migrated SOAs without an RFP → maps cleanly to `SOA`.
    - **b. PRF without RFP (`prf_no_rfp`):** Legacy PRF / Online items without an RFP → maps cleanly to `SOA` + `Online_Payment` (with selectable `Paid` vs `Pending` online status).
    - **c. RFP without CV / OR (`rfp_no_cv_or`):** Open legacy RFPs missing CV and/or OR → supports sub-filters (`Missing Both`, `Has CV · Missing OR`, `Has OR · Missing CV`) plus **Grouped by RFP** batch selection so multi-account RFPs migrate intact into `SOA` + `RFP_Request`.
  - Includes live filters (Search, Developer, Biller, Month), slow-rollout batch helpers (`Select First 10`, `Select First 25`, `Select Page`), and per-bucket CSV export.
- **Two-Stage Cutover Engine — Separate Test Sandbox vs. Permanent Live Promotion (`Code.gs v2.7.0`):**
  - **Separate Test Data (`_Transitory_SOA`, `_Transitory_Online_Payment`, `_Transitory_RFP_Request`):** Stage selected batches into isolated `_Transitory_*` sheets first (`opsStageTransitorySandbox` / `opsReadTransitorySandbox` / `opsClearTransitorySandbox`) with zero impact on live operational tabs or `Migrated_Bills_2025`.
  - **Permanent Live Promotion + Source Tagging (`opsPromoteTransitoryToLive`):** Atomically appends verified sandbox or selected batches into live `SOA`, `Online_Payment`, and/or `RFP_Request` (formula-preserving), permanently tags source rows in `Migrated_Bills_2025` as **`Migration Status = "Migrated_To_Live"`** with an audit stamp in `Migration Notes`, and cleans promoted rows out of `_Transitory_*`.
  - **Zero Double-Counting Guard (`src/services/billingService.ts`):** Hydrates `isPromotedToLive` on `MigratedBillRecord` and automatically excludes `Migrated_To_Live` rows from `Migrated_Bills_2025` duplicate checks and `buildAccountHistoricalLedger` so live `SOA`/`RFP_Request` records become the sole source of truth immediately upon promotion.

---

## v1.8.4 — 2026-12-11

### Added — Legacy 2026 Historical Migration Pipeline & Isolated Emergency Wipe Safeguard (`Code.gs v2.6.3`)
- **Read-Only Legacy Source Inspector (`scripts/google-apps-script/Code.gs`, `src/services/billingService.ts`, `src/components/LegacyMigrationPanel.tsx`):**
  - Added `opsInspectLegacySource` / `inspectLegacyMigrationSource()` to inspect legacy 2026 workbook `1gXmyP3pctlwR75ry9-x3bTwpGqRNZDQ5TK_pAtenYsc` (`POWER WATER BILLS`) strictly read-only — verified **4,243** `RFP_Request` rows (1,703 RFPs, 110 cancelled, 434 non-SOA fee candidates), **1,768** `CV_OR` rows, and **749** `Database` accounts (`v2.6.3` calibrates the ETL directly to the live schema: preserving hidden `Payee`/`CV Number`/`CV Date`/`Payment Date` columns, normalizing utility category `Type` to `Bills`, joining `CV_OR` on `Developer + RFP No`, capturing `Receipt No` + `Check No`, skipping cancelled `CV_OR` rows, and reading 2026 `Database` monthly blocks dynamically).
- **Stage 2 Dry-Run ETL with Configurable Non-SOA Fee Allocation & Flattened `CV_OR`:**
  - Added `opsRunLegacyMigrationDryRun` / `runLegacyMigrationDryRun(feeMode)` writing flat, zero-formula historical rows to temporary `_Stage_Migrated_Bills` and exception/reconciliation logs to `_Migration_Audit_Review`.
  - Supports selectable **Non-SOA Extra Charge Allocation** (`EQUAL_SPLIT` centavo-exact across active SOAs in the same RFP, or `PRIMARY_ACCOUNT` 100% on the first active SOA in that RFP; fee-only RFPs flagged for review).
  - Embeds deduplicated `CV_OR` receipts directly onto each migrated row (`CV Number`, `CV Date`, `Date Received`, `Payment Date`, `OR Summary`, `OR Count`, `Receipt Types`) with zero live lookup formulas, reconciles active monthly totals against legacy `Data base` read-only, and strictly excludes `LUT_Accnts` (reserved for Plan #3).
- **Stage 4 Atomic Commit (COMPLETED LIVE — 4,941 Rows) & Hard-Pinned Isolated Emergency Wipe Safeguard:**
  - Committed **4,941** flat historical rows cleanly to `Migrated_Bills_2025` via `opsCommitLegacyMigration` / `commitLegacyMigration()` with automatic snapshot rollback protection and immediate workspace snapshot cache invalidation.
  - Added **Isolated Emergency Wipe Safeguard** (`opsClearMigratedArchive` / `clearMigratedArchiveSafe(includeStaging)`), hard-pinned strictly to `Migrated_Bills_2025` (plus optional `_Stage_*` cleanup), preserving the sheet tab and headers via `clearContents()`, requiring Administrator role + typed `"CLEAR MIGRATED"` phrase + confirmation modal, logging `MIGRATION_RESET` to `Audit_Change_Log`, and guaranteeing zero writes to live operational tabs or User DB.
- **Full Flat Archive Hydration (`src/types/billing.ts`, `src/services/billingService.ts`, `src/components/ReportsView.tsx`):**
  - Upgraded `Migrated_Bills_2025` parsing and `buildAccountHistoricalLedger` to hydrate all 34 flat archive columns (including `orSummary`, `rfpDate`, `cvDate`, `paymentDate`, `payType`, `expectedEbanking`, `link`, `isCancelled`, `isDuplicateSuperseded`), exclude cancelled/superseded legacy rows from active duplicate checks and default ledgers, and render flattened `orSummary` strings cleanly inside the printable Disbursement Breakdown.

---

## v1.8.3 — 2026-12-11

### Fixed — Print Window Strict Isolation (No Background Workbench / Wrong Reports)
- **Portaled `RfpPrintableModal` to `document.body` (`src/components/RfpPrintableModal.tsx`, `src/index.css`):**
  - Rendered `RfpPrintableModal` via `createPortal(..., document.body)` as a direct sibling of `#root` and hid `#root` during printing via `body.rfp-modal-print-active > :not(.rfp-print-modal-shell) { display: none !important; }`, ensuring **only** the Print Window's selected pages print with zero background workbench leakage or duplicated/blank pages.
  - Added double `requestAnimationFrame` settlement before `window.print()` so selective batch print jobs (`Print All`, `Print Summary + Ledger`, `Print All Attachments`, `Print All Except RFP`, `Print RFP`) finish painting before print preview opens.

---

## v1.8.2 — 2026-12-11

### Added & Refined — Portal-Wide `MM-DD-YYYY` Inputs / `MMM DD, YYYY` Views, 3-Part RFP Number, Online Receipt Confirmation, Cancel-RFP Guardrail, Per-Account Receipts & Occupied-Height Smart Print
- **Revert Checkpoint Created Before Changes:** Local commit `50050db` tagged `checkpoint/pre-guardrails` captures the `v1.8.1` state so changes can be reverted cleanly at any time.
- **Standardized Portal Date Format (`src/utils/billingUi.ts`, `src/components/NumericDateInput.tsx`, all operational views):**
  - Replaced all native `<input type="date">` fields across **SOA Processing**, **SOA Directory**, **Online Payment**, **RFP & CV**, and **Print Window** with `<NumericDateInput />` using **`MM-DD-YYYY`** (to avoid month/day confusion; auto-normalizing `MM/DD/YYYY`, `MM-DD-YY`, `MMDDYYYY`, and `YYYY-MM-DD` on blur while storing canonical ISO `YYYY-MM-DD`).
  - Standardized all view/table/report/print date displays (`formatDisplayDate`) to **`MMM DD, YYYY`** (e.g. `Dec 15, 2026`).
- **Separated 3-Part RFP Number with Format Compliance (`src/components/RfpDisbursementWorkbench.tsx`):**
  - Split RFP Number into 3 editable inputs — **`YYYY`** (current year) `-` **`MM`** (current 2-digit month) `-` **`7-digit #`** (**starts blank**, auto-pads shorthand e.g. `123` → `0000123` on blur) — joined on post as `YYYY-MM-NNNNNNN` (`2026-12-0000123`) with strict format compliance validation before submission.
- **Online Liquidation RFP Per-Account Receipt Popup & Atomic `CV_OR` Save (`src/components/RfpDisbursementWorkbench.tsx`, `src/types/billing.ts`, `src/services/billingService.ts`):**
  - Kept **`Paid Only`** filter set to **`false`** by default while the external payment app is unlinked.
  - Clicking an online payment row in **Create RFP → From Online Payment** opens an **Online Payment Receipt Details** popup using the exact Receipt tab fields (`Account No`, `Receipt Type`, required `OR / Ref #`, required `Receipt Date` in `MM-DD-YYYY`, `Amount`, plus confirmation checkbox). Each selected line displays its receipt badge with an **Edit Receipt** shortcut, and `createRfpBatch` saves those receipts atomically into `CV_OR` (inside `opsMultiWrite` / fallback).
- **Cancel RFP "What Will Change" Preview & Prior-Status Restore (`src/services/billingService.ts`, `src/components/RfpDisbursementWorkbench.tsx`):**
  - `createRfpBatch` records each linked `Online_Payment` row's pre-RFP status (`ubpp_online_rfp_prior_status_v1` in `localStorage`) before setting `RFP Created`.
  - Added shared `previewCancelRfpImpact()` driving both the **Cancel RFP** modal's **"What will change"** preview box and `cancelRfpBatch`, restoring each row's actual prior status (with safe `Paid` fallback for legacy RFPs).
- **Fixed Print All Duplicated Pages, Strict Solo Attachments & Single/Multi-SOA Smart Print Rules (`src/components/RfpPrintableModal.tsx`, `src/index.css`):**
  - Eliminated Chrome print-preview duplicated/blank ghost pages by switching `.rfp-print-modal-shell`/`.rfp-print-root` to `position: static; display: block; overflow: visible` under `body.rfp-modal-print-active` and hiding background `header`/`main`/`nav` with `display: none !important` during modal printing.
  - Enforced strict Smart Print layout rules:
    - **Single-SOA RFP:** packs **RFP + its 1 Account Ledger** together on Page 1 whenever they fit.
    - **Multi-SOA RFP:** if **RFP** fits in a half page (`≤ 484px`), pairs **RFP + Multi-Account Summary** on Page 1, followed by Ledgers (2-up per page); otherwise puts **RFP** solo on Page 1 and **Summary** on Page 2 followed by Ledgers.
    - **Attached SOA Bills:** ALWAYS print last on their own **solo full Letter Portrait page** (never forced onto half a page).
  - Updated batch printing controls to **`Print All`**, **`Print Summary + Ledger`**, **`Print All Attachments`** (all linked SOA bills), **`Print All Except RFP`**, and **`Print RFP`**.
- **Per-Account Receipt Filtering & Sticky `Month` + `Year` Columns in Reports (`src/services/billingService.ts`, `src/components/ReportsView.tsx`, `src/index.css`):**
  - Unpacks `#<receiptNo>`, `Acct <accountNo>`, and `₱<amount>` from compact 6-column `CV_OR` `Receipt Type` cells and strictly scopes `buildAccountHistoricalLedger` receipts to the selected account (`normalizeAccountKey(o.accountNo) === normTarget`, allowing untagged receipts only on single-account RFPs).
  - Pinned **`Month`** and **`Year`** columns sticky-left in **Reports → Account Billing History** during horizontal scrolling (automatically unpinned in print layout).

---

## v1.8.1 — 2026-12-11

### Optimized — Route-Level Code Splitting (Faster First Load)
- **Lazy-loaded workbenches (`src/App.tsx`):** `AdminDashboard`, `ChangeLogView`, `OnlinePaymentWorkbench`, `ReportsView`, `RfpDisbursementWorkbench`, `SoaDirectoryView`, and `SoaProcessingWorkbench` now load on first visit via `React.lazy` + `Suspense` (with a small `Loading module…` fallback) instead of being bundled into the entry chunk.
- **Measured result (`vite build`):** entry bundle `index-*.js` dropped from **1,134 kB (gzip 275 kB)** to **410 kB (gzip 123 kB)** (~64% smaller), and the Vite `>500 kB chunk` warning is gone. Largest deferred chunks: `AdminDashboard` 299 kB (bundles `Code.gs`/README/scripts as raw text), `RfpDisbursementWorkbench` 137 kB, `billingService` 64 kB (shared), `OnlinePaymentWorkbench` 62 kB.
- **Fixed:** Admin Dashboard script viewer now derives the `Code.gs` version from the bundled file (`v2.5.0`) instead of a stale hardcoded `v2.4.2` label (commit `3f4c5bc`).

### Audit Findings (Not Yet Implemented — Awaiting Approval)
- **Performance backlog:**
  1. `firebase/auth` is still in the entry chunk (via `googleAuth.ts`); dynamic-import it only when Google OAuth / Sheets OAuth mode is used.
  2. `AdminDashboard` embeds ~4 raw script files; load them with dynamic `import('...?raw')` only when the **Database & Scripts** tab is opened.
  3. No table pagination or row virtualization in `SoaDirectoryView`, `OnlinePaymentWorkbench`, `ReportsView`, or `ChangeLogView` (no `pageSize`/windowing found); DOM cost will grow with `SOA`/`RFP_Request` row counts. Add windowing (e.g., 100-row virtual window) once data exceeds a few thousand rows.
  4. Optional: prefetch the next likely route chunk on TopBar tab hover to hide the lazy-load delay.
- **Payment-flow audit against the confirmed business flow (suggestions only, nothing changed):**
  - *Confirmed flow:* bills come from another web app → AI read → `SOA` (or manual in-hand encode). **Cheque:** RFP → Cheque & CV creation/release → payment → receipt (OR) entry. **Online:** move to the other web app → tag **Paid** there (already paid) → in this app create RFP → CV release → CV encoding → other web app confirms funds replenished.
  1. **HIGH — unpaid online rows can enter an RFP:** the `Paid only` filter in the From Online Payment list defaults to OFF (`RfpDisbursementWorkbench.tsx:216`), so `Pending` / `Processing` / `Hold` rows can get an Online Liquidation RFP, contradicting "already paid before RFP". Suggest default ON (or require a confirm override).
  2. **HIGH — cancelling an Online RFP always restores `Paid`:** `cancelRfpBatch` writes `status: 'Paid'` to every linked `Online_Payment` row (`billingService.ts:3733`), so a row that was never actually paid becomes `Paid`. Suggest remembering the prior status and restoring it.
  3. **MED — `Online_Payment.Status` is overloaded:** external states (`Pending`/`Processing`/`Paid`) and this app's pipeline states (`RFP Created`, `Paid & Liquidated`, `Moved to Cheque`) share one column, so the external "paid" evidence is overwritten when the RFP is created. Suggest separate `Payment Status` / `Disbursement Stage` columns plus `Paid Date`.
  4. **WITHDRAWN (user decision 2026-12-11) — keep "Paid & Liquidated" at CV release:** this app only sees the CV, and fund replenishment is automatic once the CV is done, so CV release is the correct final state here. No relabel needed.
  5. **MED — cheque "payment" and "receipt entry" are collapsed:** `Payment Date` is auto-filled from the latest OR date and `Paid` only appears after ORs are encoded (`billingService.ts:3565-3578`); no `Cheque No` / cheque date / bank is captured. Suggest optional cheque fields at CV release and an explicit `Mark Paid` step, with `Paid – OR pending` vs `Paid – OR complete`.
  6. **LOW–MED — stage logic duplicated with loose text matching:** RFP stage (`billingService.ts` ~1212-1232) and SOA lifecycle (~1653-1678) each infer status from `includes('paid' | 'cheque' | 'liquidat')`. Suggest one `deriveStage()` helper, canonical status constants, and unit tests.
  7. **Visibility:** add stage-aging alerts (paid online but no RFP, cheque released but no OR, RFP without CV, CV released awaiting replenishment) — fits the parked Operations Overview.
- **Workflow / UI / UX proposals (visual mockups, not implemented):**
  - **A. Bill Lifecycle Tracker drawer** — one 6-step stepper (`For Process → SOA → Online/Cheque → RFP → CV → OR/Paid`) with next-action button, linked IDs, and mini history; opened from SOA Directory, Online Payment, RFP, and Reports rows.
  - **B. Command Palette (`Ctrl+K`), saved views & bulk-action toolbar** — jump to any account/SOA/RFP/CV, plus saved filter chips and bulk `Add to Online Payment` / `Create RFP` / `Export CSV` on selected rows.
  - **C. Guided RFP flow** — `Select SOAs → Review & Format → Print & Submit` with sticky summary rail, validation checklist (same Developer/Payee, urgent due dates), and Smart Print sheet-savings preview.
  - Still parked from v1.7.0: Operations Overview KPI dashboard & live TopBar badges (Planned Feature #1).

---

## v1.8.0 — 2026-12-11

### Maintained — Workspace Cleanup & Roadmap Sync
- **Workspace Cleanup:** Removed temporary UI/UX mockup files and ~8.6 MB of unreferenced generated images and uploaded chat assets (`app/`, `public/assets/aistudio/`, `public/mockups/`) so production builds and GitHub Pages deployments stay lean.
- **Planned Roadmap Expanded to 5 Detailed Plans:** Added dedicated **Account Management (`LUT_Accnts`)** plan (master account list, account status management, account number change tracking, and unified cross-account history linking) and renamed Plan #5 to **PRF Tagging Back to Database**.

### Optimized — Code Audit & Read/Write Speed and Accuracy Upgrades (`Code.gs v2.5.0`)
- **2×–3× Faster Reads & Batched 300s Lookup Cache (`scripts/google-apps-script/Code.gs`, `src/services/billingService.ts`):**
  - Fixed blank-link RPC overhead in `readOperationalSheet_`: empty Link cells (e.g., manual on-hand SOAs) no longer trigger expensive full-sheet `getFormulas()` and `getRichTextValues()` calls on every sync.
  - Added `LUT_AccntUsage` to both `CACHEABLE_LOOKUP_TABS` and `READ_ONLY_OPERATIONAL_TABS`, upgraded lookup `ScriptCache` TTL from `120s` → `300s`, and introduced batched `getCachedTabPayloadsBatch_()` so `opsReadMultiple` checks all 6 lookup tabs in 1–2 `CacheService.getAll()` RPCs instead of 6 sequential calls.
  - Added `RFP_Request` to `linkSheets` so `HYPERLINK()` and RichText bill links are accurately extracted, and removed the 2,000-row cap on OAuth fallback reads (`!A1:AZ`).
- **Atomic Cross-Tab Writes (`opsMultiWrite` with Auto-Fallback) & Row-Identity Accuracy Guards:**
  - Added atomic `opsMultiWrite` in `Code.gs v2.5.0` and wired it into all 4 cross-tab mutations (Online Liquidation RFP creation, Online Liquidation CV release, CV/OR receipt encoding, and Online Liquidation RFP cancellation), combining multi-tab appends and updates into **1 HTTP round trip and 1 `ScriptLock`** (~50% faster writes with automatic zero-downtime fallback on older deployed scripts).
  - Added server-side **row-identity verification** (`expectedKeyColumn` / `expectedKeyValue` with auto-relocation or conflict rejection) across `SOA`, `Online_Payment`, and `RFP_Request` mutations so shifted row numbers never overwrite another record.
  - Hardened `findEffectiveLastDataRow_` (skips truncation on `LUT_*` tabs and widens operational probing to 12 columns), added normalized alphanumeric fallback in `findHeaderColumnIndex_`, fixed `createRfpBatch` blank `Submitted` date accuracy, normalized `encodeCvOrReceipts` date sorting, and invalidated snapshot cache on `moveOnlinePaymentToCheque`.
- **Reliability & Link Hygiene (`src/services/sheetsDatabase.ts`, `src/services/auditLogService.ts`, `src/components/ReportsView.tsx`):**
  - Added 30-second `AbortController` fetch timeouts to User DB and Change Log Apps Script calls so stalled requests recover cleanly, and enforced `http:`/`https:` URL validation via `sanitizeExternalUrl()` on clickable ledger links.

### Added — Reports Tab & Account Historical Ledger Report
- **New `Reports` TopBar Tab & Route (`src/components/ReportsView.tsx`, `src/types/navigation.ts`, `src/App.tsx`, `src/components/TopBar.tsx`, `src/components/BlankWelcomeView.tsx`):**
  - Added a dedicated **`Reports`** tab accessible to all operational, finance, oversight, and admin roles (`reports` route persisted across reloads).
- **Compact Left Accounts Panel with Smart Search & Clear Search:**
  - Lists **all registered accounts** consolidated from `LUT_Accnts`, `SOA`, `RFP_Request`, `Online_Payment`, and `Migrated_Bills_2025` (sorted by Developer → Payee → Account No), with an **`All` / `With History`** scope switcher.
  - Supports **multi-token Smart Search** across Account No, Payee/Biller, Developer, Site, Used For/Category/SME Type, SOA ID, RFP No, and CV No, paired with a quick **`Clear`** button (and `Escape`-key clear).
- **Account Ledger Report (RFP Attachment Format + Actual RFP, CV & Payment Details) (`src/services/billingService.ts`, `src/types/billing.ts`, `src/components/ReportsView.tsx`, `src/index.css`):**
  - Mirrors the corporate **RFP Attachment Ledger** header, 2-band metadata block (`Account Name`, `Provider`, `Category`, `SME Type`, `Service Rate`, `Used for`), 12-month Jan–Dec billing grid (with year switcher + **`All Years`** and optional **`Include cancelled RFPs`** toggle), and charcoal summary totals bar (`Total Requested`, `Total Paid`, `Total Bill Amount`, `Total Consumption`).
  - Extends every ledger row and a companion **Actual RFP, CV & Payment Breakdown** table with full actual disbursement details: **RFP No & Date**, **Pay Type / E-Banking Account Name & Account Number**, **CV Number, CV Date & Date Received**, **Payment Date**, **Official Receipts (`CV_OR` Receipt Type, Receipt No, Receipt Date & Amount)**, **Online Payment Status**, direct scanned SOA link, **Export CSV**, and clean white-paper **Print Ledger**.

### Added — Smart Print Engine (Letter Portrait, Auto 2-Up Packing, Variable RFP & Clean Full-Page SOA Bills)
- **Letter Portrait (`8.5in × 11in`) Default Print Sheet (`src/index.css`, `src/components/RfpPrintableModal.tsx`):**
  - Switched `@page` and Print Window page geometry to **Letter Portrait (`8.5in × 11in`, `0.25in` margins)** so all forms and attachments print cleanly on standard Letter paper without clipping or custom paper setup.
- **Half-Page Ledger & Multi-Account Summary:**
  - Compacted **12-Month Account Historical Ledgers** and **Multi-Account Summaries** to fit exact half-Letter slots (`5.14in` height), auto-expanding the Multi-Account Summary to a full page only when exceeding 11 accounts.
- **Variable-Height RFP Cover Slip (`Half` or `Full` Auto-Sizing):**
  - Measures the natural rendered height of the **Request For Payment (RFP)** Cover Slip dynamically (accounting for entry count and wrapped particulars): when it fits within a half-page (`≤ 482px`), it automatically occupies a **Half-Page** slot; when taller, it cleanly expands to a **Full Letter Page**.
- **Clean Full-Page Attached SOA Bills (No Extra Framing):**
  - Attached **Billing / SOA** files always print on their own **Full Letter Portrait page** with **nothing else added** (zero headers, zero titles, zero borders, zero footer links), upgraded to high-resolution `sz=w2000` preview images. Screen-only sheet labels and `Open Link` / `Print File Now` buttons remain hidden during printing.
- **Smart Print Auto 2-Up Page Packing:**
  - Automatically combines compatible half-page items onto a single Letter Portrait sheet—such as **RFP (Half) + Ledger**, **RFP (Half) + Multi-Account Summary**, or **2 Account Ledgers together**—across live preview and every selective print job (`Print All`, `Print Attachments`, `Print RFP`, `Print Selected SOA Bills`), with a top-bar **`Smart Print: ON / OFF`** toggle, live **`saved N sheet(s)`** counter, and optional dashed fold/cut line.

### Refined & Optimized — Per-Entry RFP Format, E-Banking Payee & Account Name/Number, Blank Sign-Offs, Cancelled Details Popup & CV Receiving `Date Received`
- **Individual Per-Entry `RFP Format` & Separate Particulars Rows (`src/types/billing.ts`, `src/components/RfpPrintableModal.tsx`, `src/components/RfpDisbursementWorkbench.tsx`):**
  - Replaced the generalized batch-level RFP Format dropdown with **per-entry `RFP Format` selection**: every selected SOA/account in the **Create RFP** builder and every entry in the **Open Print Window** (`Edit Fields`) now has its own auto-inferred, individually selectable `RFP Format` dropdown and live Particulars preview (persisted per entry via `ubpp_rfp_entry_formats_v2` with backward-compatible fallback).
  - Rendered each account/SOA entry on the **Request For Payment** Cover Slip as its own separate Particulars row with its own individual Amount (never combined into one block), plus a **`TOTAL (N Entries)`** footer row on multi-entry RFPs.
- **E-Banking Keeps Biller as `Payee Name` & Replaces `Check Payable To` with `Account Name` (Full Name) & `Account Number` (`src/services/billingService.ts`, `src/components/RfpDisbursementWorkbench.tsx`, `src/components/RfpPrintableModal.tsx`):**
  - Kept **`Payee Name`** strictly as the **Biller / Payee** (e.g., `MERALCO`) on both Cheque and E-Banking RFPs.
  - Replaced **`Check Payable To`** on E-Banking RFPs with **`Account Name`** (actual full name, e.g., `JONATHAN MERQUIADO`, never the alias `EO Funds` / `ELouie Payroll`) and **`Account Number`** (`6583922148520`), resolved via `resolveEbankingLookup()` for full backward compatibility with legacy saved values.
- **Blank `Checked By` & `Approved By` Sign-Offs (`src/components/RfpPrintableModal.tsx`):**
  - Initialized **`Checked By`** and **`Approved By`** to blank by default on both the **RFP Cover Slip** and **Multi-Account Summary** (still optionally editable in the **Edit Fields** drawer).
- **Cancelled RFPs Full Details Popup Modal (`src/components/RfpDisbursementWorkbench.tsx`):**
  - Replaced the inline collapsed row accordion in **`4. Cancelled RFPs`** with a dedicated **Cancelled RFP Details Popup Modal** (triggered by clicking any row or **`View Details`**), displaying full RFP metadata, Cancellation Details banner, scrollable line-by-line account breakdown with live SOA status, and direct **`Open Print Window`** / **`Close`** actions.
- **CV Receiving with `CV Number`, `CV Date` & `Date Received` (`src/types/billing.ts`, `src/services/billingService.ts`, `src/components/RfpDisbursementWorkbench.tsx`):**
  - Updated the **CV Receiving** modal (both Regular CV & Cheque and Online Liquidation CV Only) to capture **CV Number**, **CV Date**, and **Date Received**, automatically and safely appending the trailing `Date Received` column to `RFP_Request` via `Code.gs`'s non-destructive header sync (`syncMissingHeaders_`) and displaying both `CV:` and `Rcvd:` across Active RFPs, Cancelled RFPs, Details Popup, and CSV exports.
- **Audit & Performance Optimizations:**
  - Pre-indexed `CV_OR` lookup maps once per RFP print packet (`buildAccountHistoricalLedger` `preindexedCvOrByRfp`) to eliminate repeated O(N) scans on multi-account ledgers, added keyed remounting on `<RfpPrintableModal />` to guarantee clean state when switching RFPs, added `Escape`-key dismissal on the Print Window, and reset Builder format/error state cleanly on **Clear All**.
- **Roadmap Addition:** Added **Pull Migrated Bills History (`Migrated_Bills_2025`) into Account Historical Ledger & History Views** to the tracked Planned Roadmap (now **4 planned features**).

### Added — RFP Creation Sorting, Same-Developer/Same-Payee Lock, `RFP Format` Selector & Open Print Window
- **Developer → Payee Sorting & Strict Grouping Restriction (`src/components/RfpDisbursementWorkbench.tsx`):**
  - Sorted both **From SOA (Regular)** and **From Online Payment** creation queues strictly by **Developer → Payee → Account No** (blanks last), updating the lead column to **Developer & Payee**.
  - Enforced a strict **same-Developer AND same-Payee** restriction per RFP: selecting the first SOA locks the batch to that Developer and Payee, displays a lock banner with a one-click **Clear Lock**, disables/dims incompatible rows, and guards **Manual SOA** auto-selection and **Create RFP** submission.
- **`RFP Format` Selector During RFP Creation (`src/components/RfpDisbursementWorkbench.tsx`, `src/components/RfpPrintableModal.tsx`):**
  - Added an **`RFP Format (LUT_Dropdown)`** dropdown directly inside the RFP Builder with auto-inference on first account selection, live rendered Particulars preview, and per-RFP persistence (`localStorage`) carried straight into the Print Window.
- **Open Print Window — Separate RFP, Attachments & Attached SOA Bills Printing (`src/components/RfpPrintableModal.tsx`, `src/index.css`):**
  - Added an **`Open Print Window`** button directly in the RFP Builder (draft preview) and **`Print Window`** buttons across **RFP & CV Releasing** and **Cancelled RFPs**.
  - Shows both the **Request For Payment (RFP)** cover slip and all **Attachments** (Multi-Account Summary, 12-Month Account Ledgers, and **Attached SOA Bills**) with dedicated **`Print RFP`** (including right on the RFP card), separate **`Print Attachments (N)`**, **`Print Selected SOA Bills (N)`**, and **`Print All`** actions.
  - Added a selectable left sidebar listing every attachment and an **`Attached SOA Bills`** list where each SOA bill provides **`Open Link`**, immediate **`Print File Now`**, or checkbox selection for selective batch printing.

### Added — Cancelled RFPs Historical Archive, Automatic SOA Return & Strict `Cheque` / `E-Banking` RFP Types
- **Cancelled RFPs Historical Register (`4. Cancelled RFPs` tab in `src/components/RfpDisbursementWorkbench.tsx`, `src/services/billingService.ts`):**
  - Added a dedicated **Cancel RFP** modal capturing an optional cancellation reason (stored as `Cancelled (YYYY-MM-DD by user): <reason>` in `RFP_Request!RFP Cancel`) before confirmation.
  - Cancelling any RFP permanently preserves the full record in the new **`4. Cancelled RFPs`** historical archive (complete line-by-line account breakdown, billing cycles, consumption, amounts, previous CV, RFP Type/E-Banking details, live SOA re-processing status, **Print Cancelled Copy** with `CANCELLED COPY` stamp, and **Export History CSV**).
  - Every SOA linked to a cancelled RFP automatically returns to **`Without RFP`** (`No RFP`) across **SOA Directory**, **Online Payment**, and **RFP → From SOA (Regular)** for re-processing; cancelling an Online Liquidation RFP also unlocks linked `Online_Payment` rows from `RFP Created` back to `Paid`.
- **Strict `Cheque` vs `E-Banking` RFP Type Rules (`src/components/RfpDisbursementWorkbench.tsx`, `src/components/RfpPrintableModal.tsx`):**
  - Standardized **RFP Type** to **`Cheque`** or **`E-Banking`** across Regular and Online Liquidation RFPs and the print preview toolbar:
    - **`Cheque`:** Automatically sets **Check Payable To** = **Payee / Biller**.
    - **`E-Banking`:** Prompts for an **`E-Banking Remark`** from `LUT_Dropdown` (`EO Funds`, `ELouie Payroll`, etc.) and automatically populates the corresponding **Payee Name** (`Ebanking Name`) and **Account Number** (`EBanking Account`) on the builder, `RFP_Request!Expected Ebanking`, and the half-letter RFP Cover Slip.

### Added — Corporate 3-Form Half-Letter Print Packet & `LUT_Dropdown` Columns `K:O` Integration
- **Dynamic `LUT_Dropdown` `K:O` & `LUT_AccntUsage` Parsing (`src/types/billing.ts`, `src/services/billingService.ts`):**
  - Parsed **`RFP Format`** templates (`SME COMPANY USE ELECTRICITY`, `SME COMPANY USE WATER`, `SME STREETLIGHTS`) and **`EBanking Remark` / `Ebanking Name` / `EBanking Account`** lookups (`EO Funds` → `JONATHAN MERQUIADO` / `6583922148520`, `ELouie Payroll` → `LOUIE SARMIENTO` / `6583796473690`) directly from `LUT_Dropdown`, plus **`LUT_AccntUsage`** (`Used For`) and `LUT_Accnts` (`Type`, `Group`, `Modifier`/`Service Rate`).
  - Wired **`Expected E-Banking Account`** selection into the **Online Liquidation RFP Builder** (`src/components/RfpDisbursementWorkbench.tsx`), writing to `RFP_Request!Expected Ebanking` (Col AC) and fixing the `Pending CV` stage check for newly created online liquidation RFPs.
- **Exact Corporate Half-Letter (`8.5in × 5.5in`) 3-Form Print Packet (`src/components/RfpPrintableModal.tsx`, `src/index.css`):**
  - **Form 1 — Request For Payment Cover Slip:** Developer legal header (`THE NEW APEC DEVELOPMENT CORPORATION`, etc.), `RFP No.`/`RFP Date`, boxed Payee/Mode/Payable To (automatically switching to E-Banking Name, Account No & Remark on Online Liquidation RFPs), `Date Needed`, live **`LUT_Dropdown` `RFP Format`** Particulars substitution with an editable pre-print bar, and 4-cell `Prepared By`/`Checked By`/`Approved By`/`Received By` sign-off grid.
  - **Form 2 — Multi-Account RFP Summary:** Top charcoal bar + 2-row `RFP No`/`Developer`/`Total Consumption`/`Total Amount` grid, inline `Prepared By`/`Checked By` header, and dark-header 8-column breakdown table (`No`, `Account Number`, `Year`, `Month`, `Site`, `Type`, `Consumption`, `RFP Amount`).
  - **Form 3 — 12-Month Jan–Dec Account Historical Ledger:** Per-account `Last Submission` header, 2-tier charcoal metadata box (`Account Name`, `Provider`, `Category`, `SME Type`, `Service Rate`, `Used for`), fixed January–December 10-column table (`YYYY-MMM-DD` dates, `Consumption`, `Amount`, `Payment`, `Status`), and charcoal footer bar (`Total Requested`, `Total Paid`, `Total Bill Amount`), with white-paper Dark Mode print preview protection.

### Added (`Code.gs v2.4.2`) — `LUT_Dropdown` Columns `K:O` Analyzer & Expanded `LUT_*` Inspection
- Added **`analyzeLutDropdownColKtoO()`** (callable directly from the Apps Script editor toolbar) and read-only HTTP action **`opsInspectLutKtoO`** (`GET` & `POST`) to inspect `LUT_Dropdown` Columns **K through O** (headers, formula flags, full distinct values, and row-aligned `K:O` records).
- Upgraded whole-file **`opsInspect`** (and Google OAuth `inspectOperationalSpreadsheet` in `src/services/sheetsDatabase.ts`) so `LUT_Dropdown` and all `LUT_*` tabs scan up to **500 rows**, guarantee scanning through Column **O** even across blank spacer columns, return up to **100 distinct values**, and embed `colKtoO` directly on `LUT_Dropdown` JSON exports.

### Hardened (`Code.gs v2.4.1`) — Pre-Deployment Audit: Additive Header Updating, Speed & Reliability
- **Safe Non-Destructive Header Updating (`syncMissingHeaders_`, `opsSyncHeaders`, `syncAllPortalHeaders`):**
  - Auto-initializes blank header rows and safely appends missing trailing columns to the right of existing headers on `Users`, `AccessLevelDefaults`, `Audit_Change_Log`, and writable operational tabs (`SOA`, `Online_Payment`, `RFP_Request`, `CV_OR`) without ever reordering, renaming, or shifting existing data or spreadsheet formulas.
  - Added a strict server-side read-only guard (`READ_ONLY_OPERATIONAL_TABS`) protecting `For_Process`, `Migrated_Bills_2025`, `LUT_*`, and `IR_SiteSub` from accidental writes or header changes.
- **Speed & Reliability Optimizations:**
  - Upgraded `opsBatchUpdateRows` from per-row RPC loops (~50 RPCs for 10 RFP rows) to clustered bulk reads + contiguous-run `setValues()` writes (~4 RPCs total) and eliminated redundant post-write `getDisplayValues()` calls.
  - Added execution-scoped `Spreadsheet` memoization (`openSpreadsheetFast_`), zero-redundancy header probing (`resolveHeaders_`), single-pass `updateUser_`/`deleteUser_`, and chunked 120s `ScriptCache` (`getAll`/`putAll`, up to ~340 KB) so larger lookup tabs like `IR_SiteSub` and `LUT_Accnts` cache cleanly.
  - Fixed `auditReadLogs` clamping so `Today (1d)` and `3 Days (3d)` filter windows work accurately (1–14d read window vs. 7–14d pruning retention) and break early past cutoff; upgraded `auditRevertLog` to exact `TextFinder` lookup on Column A and fixed rollback of previously empty cells; added frozen-row-safe deletion (`safeDeleteRow_`/`safeDeleteRows_`), `RFP_Request` max-row formula overlap guards, `tryLock(20000)` friendly retry messaging, and `SpreadsheetApp.flush()` before lock release.

### Added — Site-Wide User Change Log & Safe Revert (`Code.gs v2.4.0`) + Complete RFP, CV/Cheque, Multi-OR (`CV_OR`) & Half-Letter Printables
- **Site-Wide User Change Log & Safe Revert (`scripts/google-apps-script/Code.gs` v2.4.0, `src/types/audit.ts`, `src/services/auditLogService.ts`, `src/components/ChangeLogView.tsx`)**
  - Connected the dedicated 3rd Google Spreadsheet **`1Dz-J2JyGLOV59eEy2xqzYGNsUvgo_ZMQDUR9HIDcMxY`** (`Audit_Change_Log`, `A:O`) strictly isolated from User DB and Operational Billing DB sync traffic.
  - Every User DB (`createUser`, `updateUser`, `deleteUser`, `writeAccessDefaults`) and Operational DB (`opsAppendRow`, `opsBatchAppendRows`, `opsUpdateRow`, `opsBatchUpdateRows`, `opsDeleteRow`) write now automatically logs actor, role, module, action, stable record key, batch ID, and Before/After JSON snapshots (with password hashes redacted) inside `LockService`.
  - Built the **Change Log** view (`change_log`, wired to `ModuleKey.AuditReports` + Admin access) with `Today` / `3d` / `7d` / `14d` window pills, User/Sheet/Action/Status filters, CSV export, side-by-side field-level Before vs. After diff modal, batch sibling navigation, manual `Prune >14d`, and conflict-checked safe **Revert / Remove** (restricted to Administrator & Sub-Administrator, guarded by `ConfirmModal`).
  - Added daily O(1) top-of-sheet batched pruning (`pruneExpiredChangeLogs()` + `setupDailyChangeLogPruneTrigger()`) plus a 6-hour lazy guard keeping 7–14 days of rolling change history.
- **RFP Creation, Manual SOA, Online Liquidation & Move to Cheque (`src/components/RfpDisbursementWorkbench.tsx`, `src/components/OnlinePaymentWorkbench.tsx`, `src/services/billingService.ts`)**
  - Added the **RFP & CV** workbench (`rfp_disbursement`, wired to `ModuleKey.InvoiceApproval` + billing access) with a formula-grid-safe `RFP_Request` writer (`findNextInsertRow_()` + `writeRowsPreservingFormulas_()` in `Code.gs v2.4.0` preserving `Bill Code`, `RFP Code`, `Expected Ebanking`, `Duplicate`, `Multiple`).
  - **Create RFP** supports both **From SOA (Regular)** (with an inline **`+ Manual SOA`** modal that appends directly to `SOA` and selects it) and **From Online Payment (Liquidation)** (pulling online-paid SOAs for liquidation & fund replenishment), for single or multi-account RFPs.
  - Added **`To Cheque`** reassignment in both **Online Payment** and **RFP → From Online Payment**, setting `Online_Payment` status to `Moved to Cheque` so previously tagged online payments immediately return to Regular Cheque SOA RFP processing.
- **CV & Cheque Releasing (OTC), Multi-OR Encoding (`CV_OR`) & Online Liquidation CV Only**
  - **Regular / OTC RFPs:** Accounting releases **CV & Cheque** (batch-updating `RFP_Request` in 1 POST via `opsBatchUpdateRows`), tagging linked SOAs **`Cheque Released`**. Afterward, users encode one or multiple **ORs / Receipts** per RFP/CV/account into **`CV_OR`** (with an **OR Register** + CSV export), tagging linked SOAs **`Paid`**.
  - **Online Payment Liquidation RFPs:** Accounting releases **CV Only** (no cheque), tagging linked SOAs **`Paid & Liquidated`** (leaving the external fund-return monitoring tracker untouched for now).
  - Updated **SOA Directory** (`src/components/SoaDirectoryView.tsx`) with live lifecycle status filters and badges (`Cheque Released`, `Paid`, `Paid & Liquidated`, `Paid Online (For Liquidation)`, `Queued Online`, `RFP Processing`, `No RFP`, `Cancelled`) plus RFP & CV references.
- **Half-Letter Printable Historical Account Ledgers & Multi-Account Current Summary (`src/components/RfpPrintableModal.tsx`, `src/index.css`)**
  - Every RFP generates a printable **`8.5in × 5.5in` half-letter** packet containing a **Historical Account Ledger** per account (billing cycle, consumption, amount, RFP No, CV No compiled across `SOA`, `RFP_Request`, and `Migrated_Bills_2025`), plus a **separate printable Current Account Summary** sheet whenever an RFP includes multiple accounts.

---

## v1.7.0 — 2026-12-10

### Improved — Clean Login & Persistent Session, Streamlined SOA Workbench, Wide-Table UX & Toasts
- **Clean Login, Theme-Adaptive Logo & Stay-Logged-In Session (`src/components/LoginView.tsx`, `src/components/PortalLogo.tsx`, `src/App.tsx`, `src/index.css`)**
  - Redesigned the login page into a centered card with an enlarged, Light/Dark theme-adaptive `PortalLogo`, discreet collapsible directory connection footer, creator credit (`Created by : Engr Louie Sarmiento - PWG 2026`), and AI coding disclosure.
  - Implemented persistent stay-logged-in sessions (`ubpp_portal_session_v1` & `ubpp_portal_route_v1` in `localStorage`, never storing password hashes) that survive reloads until explicit sign-out and automatically revalidate against the live `Users` directory on sync.
- **Streamlined SOA Processing Workbench (`src/components/SoaProcessingWorkbench.tsx`)**
  - Replaced the 3 vertically stacked left panes with a **3-Tab Segmented Switcher** (`For Process`, `Duplicates`, `Encoded`), giving each active queue full sidebar height.
  - Grouped the 19 SOA form fields into 3 scannable sections (**Statement & Account**, **Billing Cycle & Dates**, **Amounts (₱)**) and added a sticky bottom action bar with live `Total Due`, duplicate status, **`Transfer & Next →`**, and **`Ctrl+Enter`** submission shortcut.
  - Added due-date urgency badges (`Overdue`, `Due today`, `Due in Nd`) on queue cards.
- **Wide-Table Sticky Columns, Modal Stepping, Urgency Filters, CSV Export & Non-Blocking Toasts (`src/components/SoaDirectoryView.tsx`, `src/components/OnlinePaymentWorkbench.tsx`, `src/components/ConfirmModal.tsx`, `src/components/ToastBanner.tsx`, `src/utils/billingUi.ts`)**
  - Froze **`Account No`** sticky-left and **`Actions`** sticky-right on both the **SOA Directory** and **Online Payment List** tables so key identifiers and edit buttons remain visible during horizontal scrolling.
  - Added **`← Prev` / `Next →`** record stepping inside the SOA View/Edit modal, Online Payment **Inspect / Override** modal, and **Overwrite Online Payment Details** modal.
  - Added **`Due ≤ 3d / Overdue`** and **`Overridden`** quick filter pills, due-date urgency badges, and **Export CSV** for the filtered table view in both **SOA** and **Online Payment**.
  - Fixed `ConfirmModal` `Escape` key precedence (capture-phase handler closes `ConfirmModal` without dismissing underlying modals) and switched save confirmations to auto-dismissing bottom-right `ToastBanner` notifications.
- **Parked for Later (Deferred Proposal):** Operations Overview KPI landing dashboard (`BlankWelcomeView`) and TopBar live queue badges / Account dropdown (`TopBar`) are parked until remaining Phase 2C operational modules are implemented.

---

## v1.6.0 — 2026-12-10

### Added & Improved — Dedicated SOA Directory, `Date Submitted`, Non-Destructive Online Payment Overrides & Dark Mode
- **Pay Method & `Date Submitted` (`Submitted At`) Across `For_Process` and `SOA` (`src/types/billing.ts`, `src/services/billingService.ts`, `src/components/SoaProcessingWorkbench.tsx`)**
  - Surfaced `recommendedPayType` (`LUT_Dropdown H:I`) directly on **For Process** and **Duplicates** queue cards, the right-pane header subtitle, and queue search filters.
  - Added `Date Submitted` (read from `For_Process` Col D `Submitted At` and backfilled from `IR_SiteSub` Col N `Submitted At`) and `Site` backfill across `For_Process`, **Encoded SOA · No RFP** cards, SOA forms, and dynamic header-mapped `SOA` writes.
- **Dedicated `SOA` Directory Tab (`src/components/SoaDirectoryView.tsx`, `src/App.tsx`, `src/components/TopBar.tsx`, `src/components/BlankWelcomeView.tsx`, `src/types/navigation.ts`)**
  - Added the `soa_directory` (**SOA**) route for viewing, searching, filtering (status pills plus Year, Month, Type, Pay Method, and Developer dropdowns), and editing SOA records via a split View/Edit modal paired with `ScannedBillViewer`, live duplicate detection, arithmetic checks, and `ConfirmModal`-protected updates/cancellations (read-only for `viewer` accounts).
  - Removed `Row` and `SOA ID` columns from the table; arranged columns as **Account No**, **Period**, **Type**, **Payee**, **Site**, **Developer**, **Date Submitted**, **Due Date**, **Pay Method**, **Total Due**, **Status**, **Scan**, and **Actions**; set default sort to **Due Date → Payee → Developer → Pay Method**.
- **Online Payment Non-Destructive Overrides, Table Cleanup, Temporary Sorters & Collapsible Left Panel (`src/components/OnlinePaymentWorkbench.tsx`, `src/services/billingService.ts`)**
  - Added non-destructive **Total Due** and **Due Date** (plus optional `Amount Before Due`, `Pay Type`, `Status`) overwrites both pre-posting (inside the **Inspect** modal) and post-posting (via row **Edit** calling `updateOnlinePaymentRecord` / `opsUpdateRow` strictly on `Online_Payment`—the original `SOA` sheet row remains unchanged), with automatic **Overridden** diff badges against linked `SOA` rows.
  - Removed `Row (#)` and `SOA ID` columns, moved **Account No** to the first column, added view-only temporary sorters (**Temp Sort** dropdown + clickable column headers without altering Google Sheet row order), and made the left **Un-RFP'd SOAs** panel collapsible.
- **Global Persisted Dark Mode Toggle (`index.html`, `src/index.css`, `src/App.tsx`, `src/components/TopBar.tsx`, `src/components/LoginView.tsx`)**
  - Added a persisted `ubpp_theme` light/dark toggle in `TopBar` and `LoginView` with pre-paint flash prevention and high-contrast Tailwind v4 `html.dark` theme overrides.

---

## v1.5.3 — 2026-12-10

### Performance & Verified Full-Workbook Schema Alignment (`Code.gs` v2.3.0)
- **50,500-Row Sheet Read Speedup (`scripts/google-apps-script/Code.gs` v2.3.0)**
  - Whole-workbook analysis revealed `For_Process` has **50,500 drag-down formula rows** (`F: Bill Year`, `G: AccountNo`, `J: Developer`) with only 2 populated records (~959,500 cells scanned per sync), and `RFP_Request` has 1,000 formula rows with 2 populated records.
  - Added `findEffectiveLastDataRow_()` using Google Sheets' native C++ `createTextFinder('\\S').useRegularExpression(true).matchFormulaText(false).findPrevious()` across primary columns `A:E` when `lastRow > 300`, reducing `For_Process` sync reads from ~959,500 cells down to only the populated rows.
  - Added `IR_SiteSub` to the 120-second `ScriptCache` lookup set alongside `LUT_Accnts`, `LUT_Sites`, `LUT_Dropdown`, and `Migrated_Bills_2025`.
- **Whole-File Workbook Schema Analyzer & `Online_Payment` Auto-Headers (`Code.gs` v2.2.1–v2.2.2, `src/components/OperationalSheetInspector.tsx`, `src/components/OnlinePaymentWorkbench.tsx`)**
  - Replaced the focus-tab sheet analyzer with a **Whole-File Workbook Schema Analyzer** (`Analyze Whole File`) inspecting every tab in `Utility Bill V2027` (dimensions, populated row counts, headers, formulas, and sample rows).
  - Added automatic Row 1 header initialization (`ensureOperationalHeaders_`) and optional sheet creation on `opsAppendRow` / `opsBatchAppendRows`, plus a **Copy Row 1 Headers** button in **Online Payment** (eliminating empty-header posting failures).
- **Verified 13-Tab Live Schema Alignment (`src/types/billing.ts`, `src/services/billingService.ts`, `src/components/SoaProcessingWorkbench.tsx`)**
  - **Exact `Cancel` Type Match:** Aligned `SOA_CANCELLED_TYPE` to `'Cancel'` (matching `LUT_Dropdown` Column A verbatim) and added `isCancelledSoaType()` so `'Cancel'` / `'Cancelled'` are handled cleanly without duplicate dropdown options.
  - **`IR_SiteSub` Payee Backfill for 16-Column `SOA`:** Added `IR_SiteSub` (`Request ID → Biller`, `Account Number → Biller`) and `Online_Payment` (`SOA ID → Payee`) fallback lookups so encoded SOAs always resolve their `Payee` and `LUT_Dropdown H:I` suggested pay type (including both `Online` and `Online - GCash to Site`) even while the live `SOA` tab spans 16 columns (`A:P`) without a `Payee` column and `LUT_Accnts` has 0 data rows.
  - **Exact Column Mapping:** Aligned `For_Process` positional fallbacks to exact live 19 columns (`A:S`, including `D: Submitted At`, `E: Bill Month`, `F: Bill Year`, `G: AccountNo`), fixed `LUT_Sites` to read `Developer` from Column C (`SiteCode` in Col A, skipping blank `SiteName` Col B), added `AccountRef` / `AccountNoAlt` support for `LUT_Accnts`, and updated `RFP_Request` active-row checks to respect `RFP Cancel` (Col V) in addition to `RFP Status` (Col W).

---

## v1.5.2 — 2026-12-09

### Improved — Faster Read/Write Pipeline (`Code.gs` v2.2.0 + Client Snapshot Cache) & Online Payment **Inspect** Popup
- **Read & Write Speed Optimizations (`scripts/google-apps-script/Code.gs` v2.2.0, `src/services/billingService.ts`, `src/components/SoaProcessingWorkbench.tsx`, `src/components/OnlinePaymentWorkbench.tsx`)**
  - **Single-RPC Row Updates (`Code.gs` v2.2.0):** Rewrote `updateOperationalRow_` from a cell-by-cell `setValue()` loop (up to ~17 RPCs) to a single `rowRange.setValues([mergedRow])` write while preserving formula cells.
  - **Server-Side Lookup Tab Cache (`Code.gs` v2.2.0):** Added 120-second `CacheService.getScriptCache()` caching for `LUT_Accnts`, `LUT_Sites`, `LUT_Dropdown`, and `Migrated_Bills_2025` during `opsReadMultiple` (bypassed automatically on manual **Sync** and invalidated automatically on writes), plus a plain-URL fast path that skips `getFormulas()` / `getRichTextValues()` when link cells already contain plain URLs, and `openSpreadsheetFast_()` to reuse `getActiveSpreadsheet()` when container-bound.
  - **Shared Client Snapshot Cache & Zero-Wait Post-Write Patching (`src/services/billingService.ts`):** Added a 45-second shared snapshot cache with in-flight deduplication so switching between **SOA Processing** and **Online Payment** renders immediately (0ms), plus instant post-write cache patchers (`patchSnapshotAfterAppendSoa`, `patchSnapshotAfterUpdateSoa`, `patchSnapshotAfterCancelSoa`, `patchSnapshotAfterAppendOnlinePayments`) eliminating the redundant second 8-tab read roundtrip after every write.
- **Online Payment Pre-Posting Inspect Popup (`src/components/OnlinePaymentWorkbench.tsx`)**
  - Added an **`Inspect`** button on every un-RFP'd SOA row in the **Online Payment** left pane.
  - Opens a full split detail modal displaying all SOA fields (Total Due, Suggested Pay Type, Payee, Account No, Developer, Period, Type, Cycle Dates, Due Date, Grace Period, Consumption, Arrear, Current Due, Amount Before Due, Posting Status) side-by-side with the interactive **`ScannedBillViewer`**, and a direct **`Add to Online Payment`** button (confirmed via `ConfirmModal`) so processors can verify every bill before posting.

---

## v1.5.1 — 2026-12-09

### Updated — `For_Process` Inserted Columns (`E: Bill Month`, `F: Bill Year`) & Shifted Data Alignment
- **Authoritative Bill Period (`src/services/billingService.ts`, `src/types/billing.ts`)**
  - Updated `For_Process` parsing to read **`Bill Month` (Column E)** and **`Bill Year` (Column F)** directly (via header lookup with Col E/F fallback) and use them as the authoritative SOA **Month** and **Year** for prefill, queue display, and 4-key duplicate detection (`Account No + Year + Month + Type`).
  - Preserves blank/unreadable behavior if `Bill Month` or `Bill Year` is marked `UNREADABLE` (highlighted in the SOA editor), falling back to date/Request ID inference only when a cell is blank.
- **Shifted Column Alignment (`src/services/billingService.ts`, `src/components/SoaProcessingWorkbench.tsx`)**
  - Header-mapped reads dynamically track all columns shifted after Column C (`AccountNo`, `Site`, `Payee`, `Developer`, `Cycle From`, `Cycle To`, `AI Due Date`, `Grace Period`, `Consumption`, `Arrears`, `Current Amount`, `Total Amount`, `Amount Before Due`), with positional fallbacks shifted `+2` accordingly.

---

## v1.5.0 — 2026-12-09

### Added — `LUT_Dropdown` Driven Lookups, `Payee` in `SOA`, and **Online Payment** Tab (`Online_Payment`)
- **Authoritative SOA Type Tagger (`LUT_Dropdown` Column A) (`src/services/billingService.ts`, `src/components/SoaProcessingWorkbench.tsx`)**
  - SOA Transaction Type dropdown now reads directly from **`LUT_Dropdown` Column A** (preserving sheet order, keeping `Cancelled` available for SOA cancellation, and falling back to defaults only if Column A is empty).
- **`Payee` Added to `SOA` (`src/types/billing.ts`, `src/services/billingService.ts`, `src/components/SoaProcessingWorkbench.tsx`)**
  - Added the `Payee` field to SOA form encoding, prefill from `For_Process`, account lookup autocomplete (`LUT_Accnts`), and header-mapped reads/writes to the `SOA` tab (safe regardless of which column `Payee` sits in).
- **Recommended Payment Method Lookup (`LUT_Dropdown` Columns `H:I`) (`src/services/billingService.ts`)**
  - Looks up each payee's recommended payment method from **`LUT_Dropdown` `H:I`** (`Payee` → `Recommended Pay Method`), displayed live while encoding in **SOA Processing** and tagged on every un-RFP'd SOA.
- **New Online Payment Tab (`src/components/OnlinePaymentWorkbench.tsx`, `src/App.tsx`, `src/components/TopBar.tsx`, `src/config/modules.ts`)**
  - Dedicated 2-pane **Online Payment** module backed by the **`Online_Payment`** sheet in `Utility Bill V2027` (using the existing `Code.gs` v2.1.1 `opsReadMultiple` + `opsBatchAppendRows` — no Apps Script redeploy required).
  - **Left Pane:** Lists active encoded SOAs with **no RFP tag**, tags each row with its **suggested Pay Type** (`LUT_Dropdown H:I`), **sorts by Pay Type** (`Online` first, then alphabetical, then Payee → Developer), **auto-filters to `Online` by default** (with 1-click toggles for `All` or other pay types + search/clear), and supports single **Add** or multi-select **Add Selected** (with `ConfirmModal` approval).
  - **Right Pane:** Live table view of `Online_Payment` rows with row count, total ₱ amount, filter/clear bar, and clickable bill links.

---

## v1.4.2 — 2026-12-09

### Improved — SOA Processing Queue Sorting, Compact Search & Read-Only `For_Process` Safeguard
- **Biller → Developer Sorting (`src/services/billingService.ts`, `src/types/billing.ts`)**
  - All three left panes (**For Process**, **Duplicates**, and **Encoded SOA · No RFP**) are now sorted alphabetically by **Biller (Payee)** followed by **Developer**, with SOA records enriched from `LUT_Accnts` / `For_Process` biller lookups.
- **Cleaner Queue List & Compact Search (`src/components/SoaProcessingWorkbench.tsx`)**
  - Added a compact search input with a one-click **Clear (`×`)** button directly above the 3 stacked panes.
  - Removed `Request ID` / `SOA ID` clutter from list rows and moved **`Month Year` inline with `Account No`**, displaying `Biller` and `Developer` cleanly underneath.
- **Strictly Read-Only `For_Process` (`src/services/billingService.ts`, `src/components/SoaProcessingWorkbench.tsx`)**
  - Removed `deleteForProcessRow` and all `For_Process` row-deletion UI controls because `For_Process` is generated by a `=QUERY(...)` formula in cell `A1`. Once an item is appended to `SOA`, the external submission web app untags its pending status and removes it from `For_Process` automatically.

---

## v1.4.1 — 2026-12-09

### Fixed — SOA Sync Timeout / Endless Spinner (`Code.gs` v2.1.1, `src/services/billingService.ts`)
- Fixed severe Apps Script hang in `readOperationalSheet_` where calling `getRichTextValues()` and `getRuns()` across every cell of 1,000-row formula-filled tabs (`For_Process`, `RFP_Request`) triggered tens of thousands of GAS RPC calls.
- Optimized `readOperationalSheet_` to fetch `getDisplayValues()` in **1 single RPC call per tab** and extract RichText/hyperlink URLs **exclusively on link-named columns of actual non-empty rows** on `For_Process` and `SOA` (`linkSheets`), plus added `testBenchmarkSoaSync()` in `Code.gs`.
- Added a 30-second `AbortController` timeout in `billingService.ts` so the SOA sync spinner never hangs silently.

---

## v1.4.0 — 2026-12-09

### Phase 2 — 4-Pane SOA Processing Workbench (`For_Process` → `SOA`)
- **4-Pane Operational Interface (`src/components/SoaProcessingWorkbench.tsx`, `src/components/ScannedBillViewer.tsx`)**
  - **Left Column (3 Stacked Panes):**
    1. **For Process** — Lists pending utility web app submissions (`For_Process`) ready for SOA transfer, flagging `UNREADABLE` fields and arithmetic mismatches.
    2. **Duplicates** — Automatically flags `For_Process` items whose **`Account No + Year + Month + Transaction Type`** combination already exists in `RFP_Request`, `Migrated_Bills_2025`, or active `SOA` rows (displaying the exact source tab and reference ID).
    3. **Encoded SOA · No RFP** — Lists encoded `SOA` rows that do not yet have a corresponding `RFP_Request`, with an optional toggle to include `Cancelled` SOAs.
  - **Right Main Pane (Split SOA Details & Scanned Bill Viewer):**
    - Prefills verified fields from `For_Process` while leaving `UNREADABLE` and `NOT ON BILL` values blank; marks `Grace Period`, `Arrear`, and `Amount Before Due` as optional.
    - Supports **Manual On-Hand SOA Entry** (`+ Manual SOA`) with account lookup autocomplete (`LUT_Accnts` / `LUT_Sites`) for bills that bypassed the submission web app.
    - Supports all 9 exact SOA Transaction Types (`Bills`, `Transfer Fee`, `Transaction Fee`, `Recon Fee`, `Membership Fee`, `Surcharge`, `Penalties`, `SD Update`, `LBC`) plus **Cancel SOA** (`Type = Cancelled`, preserving audit rows while freeing the duplicate key).
    - Embedded **Scanned Bill Viewer** supporting Google Drive file/folder embeds, direct images with zoom/rotate, external open links, and local PDF/image scan previews.
    - Live duplicate checking, arithmetic check (`Arrear + Current Due` vs. `Total Due`), header-mapped writes safeguarding the `O`/`P` column swap (`Amount Before Due` vs. `Total Due`), and `ConfirmModal` approval before every Google Sheets write.
- **Unified Apps Script Bridge v2.1.0 (`scripts/google-apps-script/Code.gs`)**
  - Upgraded `readOperationalSheet_` to automatically extract clickable URLs from Google Sheets RichText links, Smart Chips, and `=HYPERLINK(...)` formulas (fixing blank display values in `For_Process` Col C `Drive Folder Link`).
  - Hardened `opsReadMultiple` so reading all 7 operational/lookup tabs in 1 lock-free POST tolerates empty or missing optional tabs cleanly.
- **Module Access & Navigation (`src/config/modules.ts`, `src/App.tsx`, `src/components/TopBar.tsx`, `src/components/BlankWelcomeView.tsx`)**
  - Activated `ModuleKey.BillsIntake` (`SOA Processing`) behind existing role/override module gates.

---

## v1.3.0 — 2026-12-09

### Unified Single Apps Script Bridge (`scripts/google-apps-script/Code.gs` v2.0.0)
- Merged User DB (`1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY`) and Operational Billing DB (`1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc`: `For_Process`, `SOA`) into a **single `Code.gs` deployment** sharing your existing `/exec` URL (`VITE_APPS_SCRIPT_URL`) — no second URL or secret needed.
- Enforced strict spreadsheet ID isolation per action group (User DB actions can never access the Billing sheet and vice versa).
- Operational actions added: lock-free `opsInspect`, `opsReadSheet`, `opsReadMultiple`, plus locked formula-safe `opsAppendRow`, `opsBatchAppendRows`, `opsUpdateRow` (partial cell patches preserving formulas), and `opsDeleteRow`, alongside `testInspectOperationalSheet()`.
- Connected **Operational Billing Sheet Inspector** (`src/components/OperationalSheetInspector.tsx`) directly to the portal's existing `VITE_APPS_SCRIPT_URL` and removed the redundant separate `OperationalBilling.gs` file.

---

## v1.2.1 — 2026-12-08

### Added
- **Operational Billing Apps Script Bridge (`scripts/google-apps-script/OperationalBilling.gs`)**
  - Dedicated read/write Apps Script Web App pinned to operational spreadsheet `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` (`For_Process`, `SOA`), isolated from the User DB spreadsheet.
  - Lock-free reads (`inspect`, `readSheet`, `readMultiple`) with formula-column detection and a direct editor helper (`testInspectOperationalSheet()`).
  - Locked, formula-safe writes (`appendRow`, `batchAppendRows`, `updateRow` partial cell patches, `deleteRow`) with cell formula-injection sanitization.
- **In-App Viewer & Inspector Integration (`src/components/AdminDashboard.tsx`, `src/components/OperationalSheetInspector.tsx`)**
  - Added `OperationalBilling.gs` to **Admin Dashboard → Database & Scripts** for 1-click Copy/Download and enabled Apps Script URL inspection mode directly in the Operational Sheet Inspector.

---

## v1.2.0 — 2026-12-08

### Added
- **Portal Brand Icon & Favicon (`public/favicon.svg`, `src/components/PortalLogo.tsx`, `index.html`, `src/components/TopBar.tsx`, `src/components/LoginView.tsx`)**
  - Designed a custom scalable SVG icon & favicon inspired by the layered blue-to-teal-to-emerald flow chevrons with a curled document corner on a dark navy squircle.
  - Wired relative `./favicon.svg` (compatible with both AI Studio and GitHub Pages subpath hosting) and integrated `PortalLogo` cleanly into `TopBar` and `LoginView`.
- **Read-Only Operational Billing Sheet Inspector (`src/services/sheetsDatabase.ts`, `src/components/OperationalSheetInspector.tsx`, `src/components/AdminDashboard.tsx`)**
  - Registered operational billing spreadsheet `1gcA-Mia4mQowKvCqFAQD0bJUuxDzpirgkowPqz04swc` (focus tabs: `For_Process`, `SOA`).
  - Because the spreadsheet is private, added a strictly read-only Google Sheets OAuth schema analyzer inside **Admin Dashboard → Database & Scripts** that extracts tab metadata, header rows, inferred column types, distinct values, shared headers, and 1-click JSON export.

### Changed (Temporary Testing Override — Flagged for Cleanup)
- **Lowered Password Standard (`src/utils/crypto.ts`, `src/components/PasswordChangeView.tsx`, `src/components/LoginView.tsx`, `src/components/UserEditorModal.tsx`, `src/components/PasswordResetModal.tsx`)**
  - Set `PASSWORD_POLICY_MODE = 'testing'` (4+ character minimum, 6-char simple auto-generated defaults) while keeping PBKDF2-SHA256 (`100,000` iterations) hashing active.
  - **Standing Reminder:** Prompt to restore `PASSWORD_POLICY_MODE = 'strict'` (8+ chars, upper, lower, digit, symbol) whenever the user says *"remove temporary and placeholder"*.

---

## v1.1.0 — 2026-12-08

### Performance Optimizations (Read, Write & Sync)

- **Single-Request Batched Sync (`scripts/google-apps-script/Code.gs`, `src/services/sheetsDatabase.ts`)**
  - Added a batched `syncAll` action in `Code.gs` returning spreadsheet inspection, `Users`, and `AccessLevelDefaults` in **1 round-trip** instead of 3 sequential calls (with automatic parallel `Promise.all` fallback for older deployments).
  - Removed `LockService` locking from read-only Apps Script actions (`syncAll`, `inspect`, `readUsers`, `readAccessDefaults`) so reads never queue behind locks.
  - Switched Google Sheets API v4 reads to `values:batchGet` and cached worksheet tab IDs in memory to eliminate redundant metadata calls on deletes/writes.
  - Added in-flight sync deduplication and eliminated a duplicate sync trigger when switching Apps Script mode.
- **Fast Single-Call Writes & Instant State Updates (`src/App.tsx`, `src/services/sheetsDatabase.ts`, `scripts/google-apps-script/Code.gs`)**
  - Replaced `sheet.appendRow()` in `Code.gs` with direct `getRange(nextRow, ...).setValues(...)` returning the exact `rowIndex`.
  - `createUser`, `updateUser`, `deleteUser`, `saveAccessDefaults`, and password updates now apply returned records directly to local React state without triggering a slow 3-call full directory reload after every write.

---

## v1.0.2 — 2026-12-08

### Fixed

- **GitHub Pages Peer Dependency Resolution (`.github/workflows/deploy-pages.yml`)**
  - Updated the workflow install step to `npm install --legacy-peer-deps` to prevent `ERESOLVE` peer-dependency conflicts with Vite 8 / Tailwind v4 on GitHub Actions runners.

---

## v1.0.1 — 2026-12-08

### Fixed

- **GitHub Pages Actions Build (`.github/workflows/deploy-pages.yml`)**
  - Removed `cache: "npm"` and replaced strict `npm ci` with lockfile-aware `npm install` fallback (resolves `Dependencies lock file is not found` when syncing from AI Studio's `bun.lock` workspace) and bumped runner Node version to `22`.

---

## v1.0.0 — 2026-12-08 (Phase 1 Production-Ready)

### Security Hardening & Cleanup

- **Removed Temporary Setup Bypass (`src/App.tsx`, `src/components/LoginView.tsx`, `src/components/AdminDashboard.tsx`)**
  - Removed all temporary setup bypass login paths and preview banners. Access to the Admin Dashboard and User DB scripts is now strictly restricted to authenticated accounts with the `admin_users` module.
- **Restored Strict Password Policy (`src/utils/crypto.ts`, `src/components/PasswordChangeView.tsx`)**
  - Removed temporary 4-character testing mode and re-enabled full complexity enforcement: minimum 8 characters, uppercase letter, lowercase letter, numeric digit, and special symbol, stored as salted PBKDF2-SHA256 digests (`100,000` iterations).
- **Cleaned Up Sample Placeholders (`src/components/LoginView.tsx`, `src/components/UserEditorModal.tsx`, `README.md`)**
  - Replaced sample person/email placeholder strings with clean neutral prompts across login and user management forms.

### Verified Phase 1 Capabilities

- Live User DB connection to Google Spreadsheet `1WxhISIWDn2K5wvG1SQhCM2HJC84nCqLG9MvCUC17YaY` (`Users` & `AccessLevelDefaults`) via deployed Apps Script Web App (`VITE_APPS_SCRIPT_URL`) and Google Sheets API v4.
- Initial Administrator account verified; default-password forced rotation, personal-password-only login enforcement, self-service password change, Admin Dashboard CRUD, editable access-level defaults, and per-user module overrides all confirmed working.

---

## v0.1.3 — 2026-12-08

### Changed (Temporary Testing Mode — Superseded in v1.0.0)

- Temporarily relaxed password minimum to 4 characters during end-to-end credential flow testing.

---

## v0.1.2 — 2026-12-08

### Added & Improved

- Apps Script environment auto-connect with masked connection status in `LoginView`.
- Cleaned `.env.example` to keep only portal configuration variables.
- Deployed `Code.gs`, executed `initializePortalSheets()`, configured `VITE_APPS_SCRIPT_URL`, and synced repository to GitHub.

---

## v0.1.1 — 2026-12-08

### Added

- In-app Database Scripts Viewer (Copy & Download for `Code.gs`, `sheets-db.mjs`, `hash-password.mjs`, and deployment guide) inside **Admin Dashboard → Database & Scripts**.
- Documented strict separation between the User DB spreadsheet and future Phase 2 operational billing spreadsheets.

---

## v0.1.0 — 2026-12-08

### Added

- Initial Utility Bills Processing Portal with Google Sheets User DB, PBKDF2-SHA256 hashing, default vs. current password enforcement, module-restricted RBAC (including Administrator and Sub Administrator), Admin Dashboard, Blank Welcome Page, database scripts, Antigravity sync files, and GitHub Pages workflow.
