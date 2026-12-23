import { AccountLookupEntry, BillerRecord, MasterAccountRecord } from '../types/billing';
import {
  BuiltInSystemRule,
  SpecialRuleRecord,
  SpecialRuleType,
} from '../types/specialRules';

export const BOCAUE_WATER_ALT_ACCOUNT_RULE_ID = 'RULE-BWD-ALT-ACCT';

/**
 * Default configurable special rules seeded automatically so critical biller exceptions
 * take effect immediately out-of-the-box and can be toggled or customized in Admin -> Special Rules.
 */
export const DEFAULT_SPECIAL_RULES: SpecialRuleRecord[] = [
  {
    rowIndex: 0,
    ruleId: BOCAUE_WATER_ALT_ACCOUNT_RULE_ID,
    ruleName: 'Bocaue Water District — Use Alt Account No. on RFP Print Files',
    ruleType: 'RFP_PRINT_USE_ALT_ACCOUNT',
    targetBiller: 'Bocaue Water District',
    scope: 'All RFP Print Files (Cover Slip, Summary, 12-Month Ledger, Attached SOA Labels)',
    enabled: true,
    priority: 10,
    configJson: JSON.stringify({ fallbackToPrimaryWhenBlank: true }),
    notes:
      'Uses LUT_Accnts.AccountNoAlt (CAN / Alt Account No.) whenever generating or printing RFP cover slips, multi-account summaries, 12-month historical ledgers, attached SOA bill labels, and RFP particulars previews for Bocaue Water District. Underlying sheet records keep primary AccountNo for ledger joins and duplicate checks.',
    updatedBy: 'System Default',
    updatedAt: '2026-12-20',
    isBuiltInDefault: true,
    isPersisted: false,
  },
];

/**
 * Complete catalog of portal-wide specific business rules shown inside Admin -> Special Rules
 * so administrators have one central reference window for every active system rule.
 */
export const BUILT_IN_SYSTEM_RULES: BuiltInSystemRule[] = [
  {
    id: 'SYS-RFP-BATCH',
    title: 'Strict Same-Developer & Same-Payee RFP Batching',
    category: 'RFP & Print',
    moduleLabel: 'RFP & CV · Create / Edit / Transfer',
    summary:
      'Every RFP batch enforces a single Developer and single Payee (Biller) across all line items. Adding or transferring SOAs filters strictly to matching Developer + Payee.',
    enforcement: 'Enforced in UI selection & backend payloads',
  },
  {
    id: 'SYS-RFP-NUMBER',
    title: '3-Part Official RFP Number Format & Pre-RFP Print Lockout',
    category: 'RFP & Print',
    moduleLabel: 'RFP & CV · Print Window',
    summary:
      'Official RFP numbers follow YYYY-MM-NNNNNNN and are unique per (Developer + RFP No) — numbers may repeat across different Developers, but never within the same Developer. Opening Draft Print View locks the session until the official RFP number is saved or explicitly discarded with attestation.',
    enforcement: 'Enforced with localStorage recovery lock',
  },
  {
    id: 'SYS-RFP-SMART-PRINT',
    title: 'Smart Print Letter Portrait Auto-Packing & Full-Page Scans',
    category: 'RFP & Print',
    moduleLabel: 'RFP & CV · Print Engine',
    summary:
      'Auto-packs variable Cover Slips, Multi-Account Summaries, and 12-Month Account Ledgers onto Letter Portrait sheets while printing attached SOA bills cleanly on solo full pages.',
    enforcement: 'Automatic in RfpPrintableModal',
  },
  {
    id: 'SYS-RFP-EBANKING',
    title: 'E-Banking RFP Payee Preservation & Account Lookup',
    category: 'RFP & Print',
    moduleLabel: 'RFP & CV · LUT_Dropdown!K:O',
    summary:
      'E-Banking RFPs retain the utility Biller as Payee while populating E-Banking Account Name and Account Number from LUT_Dropdown!K:O, with Checked By and Approved By kept blank for wet signatures.',
    enforcement: 'Automatic on E-Banking slip generation',
  },
  {
    id: 'SYS-RFP-FEES',
    title: 'Non-Bill Fee Consolidation on RFP Cover Slip & Summary',
    category: 'RFP & Print',
    moduleLabel: 'RFP & CV · Fee Engine',
    summary:
      'Connected non-bill SOAs (Transfer Fee, Transaction Fee, Recon Fee, Surcharge, Penalties, Membership Fee, etc.) sharing the same Account + Year + Month consolidate cleanly with their parent bill total and fee breakdown.',
    enforcement: 'Automatic in RFP creation & print',
  },
  {
    id: 'SYS-ONLINE-MULTIMONTH',
    title: 'Multi-Month Online Consolidation to Latest Month & Arrears Backtracking',
    category: 'Online & Multi-Month',
    moduleLabel: 'Online Payment Desk & Online Pay',
    summary:
      'Unpaid multi-month online bills consolidate onto the latest month, backtracking prior months against the latest month’s encoded Arrear to prevent double-counting. Marking Paid tags the latest month Paid Online and older months Consolidated into <Latest Month>.',
    enforcement: 'Automatic in To Pay & Mark Paid',
  },
  {
    id: 'SYS-ONLINE-MIG-GUARD',
    title: 'Unpaid Migrated PRF Guard (MIG-* Entries)',
    category: 'Online & Multi-Month',
    moduleLabel: 'Online Payment Desk & 2026 Cutover',
    summary:
      'Migrated MIG-* PRF entries require actual payment evidence (Payment Date, Paid By, Payment Ref, or Actual Amount Paid) before moving to Paid Online / For RFP; unpaid migrated rows stay in To Pay Online.',
    enforcement: 'Enforced in Online Pay, Desk & Cutover',
  },
  {
    id: 'SYS-ONLINE-LIQ',
    title: 'Online Liquidation CV-Only Release & Independent Replenishment',
    category: 'Online & Multi-Month',
    moduleLabel: 'RFP & CV · Online Replenishment',
    summary:
      'Online Liquidation RFPs track CV release and fund replenishment independently so early fund replenishment before CV issuance is captured without breaking CV/OR completion.',
    enforcement: 'Enforced in CV & Liquidation workflows',
  },
  {
    id: 'SYS-SOA-ADVANCE',
    title: 'Advance Payment, Credit Carryover & Zero-Bill Auto-Processing',
    category: 'SOA & Advances',
    moduleLabel: 'Bill Intake · SOA Directory · Ledgers',
    summary:
      'Full Advance, Overpayment / Credit Carryover (Total Due < 0), and ₱0 Zero Bills auto-close at SOA without generating unnecessary RFPs while tracking running advance/credit balances in all ledgers.',
    enforcement: 'Automatic on SOA save & ledger build',
  },
  {
    id: 'SYS-SOA-CONTEST',
    title: 'Contested SOA Payment & RFP Hold Guard',
    category: 'SOA & Advances',
    moduleLabel: 'SOA Directory · Online Pay · RFP Creation',
    summary:
      'SOAs marked Contested are held out of active payment queuing and RFP creation until explicitly resolved by an authorized user.',
    enforcement: 'Enforced across Online Pay & RFP queues',
  },
  {
    id: 'SYS-SOA-DUP',
    title: 'Cross-Sheet Duplicate Billing Guard',
    category: 'SOA & Advances',
    moduleLabel: 'Bill Intake · SOA Directory',
    summary:
      'Checks Account No. (plus linked historical/Alt account aliases via AccntID) + Year + Month + Type across active SOA, non-cancelled RFP_Request, and Migrated_Bills_2026 before saving.',
    enforcement: 'Live validation in SOA Intake & Edit',
  },
  {
    id: 'SYS-RPT-CV-STREETLIGHTS',
    title: 'Streetlights-Only Multi-Month CV Report Filter',
    category: 'Reports & Archive',
    moduleLabel: 'Reports · CV Report',
    summary:
      'The multi-month CV Report matrix filters strictly to Streetlights utility accounts and auto-loads archived years on demand from the dedicated Historical Archive workbook.',
    enforcement: 'Enforced in CvReportPanel',
  },
  {
    id: 'SYS-GOV-APPROVALS',
    title: 'Edit / Cancel / Transfer Approval Gate vs. Direct Bypass',
    category: 'Governance & Access',
    moduleLabel: 'Approvals · RBAC',
    summary:
      'Users without the BypassApproval module submit SOA edits and RFP edits/cancellations/transfers to the Pending Approval queue with Before/After diffs for Supervisor/Admin execution.',
    enforcement: 'Enforced via RBAC ModuleKey.BypassApproval',
  },
  {
    id: 'SYS-GOV-ISOLATION',
    title: 'Strict Multi-Spreadsheet Isolation & Read-Only Sheet Guards',
    category: 'Governance & Access',
    moduleLabel: 'Apps Script Bridge (Code.gs)',
    summary:
      'User DB, Operational Billing DB, Audit Log DB, Historical Archive DB, Legacy 2026 Source, and PRF Schedule are isolated by server-side spreadsheet allowlists; For_Process, Migrated_Bills_2026, IR_SiteSub, LUT_Sites, and LUT_Dropdown are strictly read-only.',
    enforcement: 'Enforced server-side in Code.gs',
  },
];

function normText(raw: string | undefined | null): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function normCompact(raw: string | undefined | null): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function cleanAltAccount(raw: string | undefined | null): string {
  const val = String(raw || '').trim();
  if (!val) return '';
  const low = val.toLowerCase();
  if (low === '-' || low === '—' || low === 'n/a' || low === 'none' || low === '0') {
    return '';
  }
  return val;
}

export function normalizeSpecialRuleType(raw: string | undefined): SpecialRuleType {
  const norm = String(raw || '')
    .trim()
    .toUpperCase();
  if (norm === 'CUSTOM_BILLER_NOTE') return 'CUSTOM_BILLER_NOTE';
  return 'RFP_PRINT_USE_ALT_ACCOUNT';
}

/**
 * Merges rows loaded from Google Sheets `Special_Rules` with built-in default rules.
 * If a built-in default Rule ID exists in the sheet, the persisted sheet row takes full precedence.
 */
export function mergeSpecialRulesWithDefaults(
  persistedRows: SpecialRuleRecord[] | undefined | null
): SpecialRuleRecord[] {
  const rows = Array.isArray(persistedRows) ? persistedRows : [];
  const persistedById = new Map<string, SpecialRuleRecord>();
  const builtInIds = new Set(DEFAULT_SPECIAL_RULES.map((r) => r.ruleId.toUpperCase()));

  for (const row of rows) {
    const idKey = (row.ruleId || '').trim().toUpperCase();
    if (!idKey) continue;
    persistedById.set(idKey, {
      ...row,
      isPersisted: true,
      isBuiltInDefault: builtInIds.has(idKey),
    });
  }

  const merged: SpecialRuleRecord[] = [];
  for (const def of DEFAULT_SPECIAL_RULES) {
    const idKey = def.ruleId.toUpperCase();
    const override = persistedById.get(idKey);
    if (override) {
      merged.push(override);
      persistedById.delete(idKey);
    } else {
      merged.push({ ...def });
    }
  }

  for (const extra of persistedById.values()) {
    merged.push(extra);
  }

  return merged.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.ruleName.localeCompare(b.ruleName);
  });
}

/**
 * Checks whether a rule's `targetBiller` matches any candidate biller string
 * directly or via canonical `LUT_Billers` name / legal payee / code / aliases.
 */
export function matchesSpecialRuleBiller(
  targetBiller: string,
  candidateBillers: Array<string | undefined | null>,
  billers?: BillerRecord[]
): boolean {
  const targetNorm = normText(targetBiller);
  const targetCompact = normCompact(targetBiller);
  if (!targetNorm || !targetCompact) return false;

  // Build expanded match tokens for the target biller using LUT_Billers if available
  const targetNormSet = new Set<string>([targetNorm]);
  const targetCompactSet = new Set<string>([targetCompact]);

  if (Array.isArray(billers) && billers.length > 0) {
    for (const b of billers) {
      const bFields = [b.billerName, b.legalPayeeName, b.billerCode, ...(b.aliases || [])];
      const matchesRegistry = bFields.some((f) => {
        const fn = normText(f);
        const fc = normCompact(f);
        return (
          (fn && (fn === targetNorm || fn.includes(targetNorm) || targetNorm.includes(fn))) ||
          (fc && fc.length >= 4 && fc === targetCompact)
        );
      });
      if (matchesRegistry) {
        for (const f of bFields) {
          const fn = normText(f);
          const fc = normCompact(f);
          if (fn) targetNormSet.add(fn);
          if (fc && fc.length >= 4) targetCompactSet.add(fc);
        }
      }
    }
  }

  for (const rawCand of candidateBillers) {
    const candNorm = normText(rawCand);
    const candCompact = normCompact(rawCand);
    if (!candNorm) continue;

    for (const tn of targetNormSet) {
      if (candNorm === tn || candNorm.includes(tn) || (tn.length >= 6 && tn.includes(candNorm))) {
        return true;
      }
    }
    if (candCompact.length >= 4 && targetCompactSet.has(candCompact)) {
      return true;
    }
  }

  return false;
}

export interface RfpPrintAccountResolution {
  displayAccountNo: string;
  primaryAccountNo: string;
  altAccountNo: string;
  usedAltAccount: boolean;
  missingAltWarning: boolean;
  matchedRule: SpecialRuleRecord | null;
}

function normalizeAcctKeySimple(raw: string | undefined | null): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

/**
 * Resolves the account number to render in ALL RFP print outputs & particulars previews.
 * When an active `RFP_PRINT_USE_ALT_ACCOUNT` rule matches the biller (e.g. Bocaue Water District),
 * returns `LUT_Accnts.AccountNoAlt` when available (falling back cleanly to primary AccountNo if blank).
 */
export function resolveRfpPrintAccountDisplay(params: {
  accountNo: string;
  biller?: string;
  lookup?: AccountLookupEntry;
  masterAccounts?: MasterAccountRecord[];
  specialRules?: SpecialRuleRecord[];
  billers?: BillerRecord[];
}): RfpPrintAccountResolution {
  const primaryAccountNo = String(params.accountNo || '').trim();
  const effectiveRules = mergeSpecialRulesWithDefaults(params.specialRules);
  const activeAltRules = effectiveRules.filter(
    (r) => r.enabled && r.ruleType === 'RFP_PRINT_USE_ALT_ACCOUNT'
  );

  let matchedMaster: MasterAccountRecord | undefined;
  const primaryNorm = normalizeAcctKeySimple(primaryAccountNo);
  if (primaryNorm && Array.isArray(params.masterAccounts)) {
    matchedMaster = params.masterAccounts.find((m) => {
      if (normalizeAcctKeySimple(m.currentAccountNo) === primaryNorm) return true;
      if (normalizeAcctKeySimple(m.currentAccountNoAlt) === primaryNorm) return true;
      return (m.linkedAccountNos || []).some((la) => normalizeAcctKeySimple(la) === primaryNorm);
    });
  }

  const candidateBillers = [params.biller, params.lookup?.payee, matchedMaster?.biller];
  const matchedRule =
    activeAltRules.find((rule) =>
      matchesSpecialRuleBiller(rule.targetBiller, candidateBillers, params.billers)
    ) || null;

  const altAccountNo =
    cleanAltAccount(params.lookup?.accountNoAlt) ||
    cleanAltAccount(matchedMaster?.currentAccountNoAlt);

  if (!matchedRule) {
    return {
      displayAccountNo: primaryAccountNo,
      primaryAccountNo,
      altAccountNo,
      usedAltAccount: false,
      missingAltWarning: false,
      matchedRule: null,
    };
  }

  if (altAccountNo) {
    return {
      displayAccountNo: altAccountNo,
      primaryAccountNo,
      altAccountNo,
      usedAltAccount: true,
      missingAltWarning: false,
      matchedRule,
    };
  }

  return {
    displayAccountNo: primaryAccountNo,
    primaryAccountNo,
    altAccountNo: '',
    usedAltAccount: false,
    missingAltWarning: true,
    matchedRule,
  };
}
