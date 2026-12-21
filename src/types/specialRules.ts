export const SPECIAL_RULES_SHEET_NAME = 'Special_Rules';

export const SPECIAL_RULES_HEADERS = [
  'Rule ID',
  'Rule Name',
  'Rule Type',
  'Target Biller',
  'Scope',
  'Enabled',
  'Priority',
  'Config JSON',
  'Notes',
  'Updated By',
  'Updated At',
] as const;

export type SpecialRuleType = 'RFP_PRINT_USE_ALT_ACCOUNT' | 'CUSTOM_BILLER_NOTE';

export interface SpecialRuleTypeMeta {
  type: SpecialRuleType;
  label: string;
  shortLabel: string;
  defaultScope: string;
  description: string;
}

export const SPECIAL_RULE_TYPES: SpecialRuleTypeMeta[] = [
  {
    type: 'RFP_PRINT_USE_ALT_ACCOUNT',
    label: 'RFP Print · Use Alt Account Number (AccountNoAlt)',
    shortLabel: 'RFP Print · Alt Account No.',
    defaultScope: 'All RFP Print Files (Cover Slip, Summary, 12-Month Ledger, Attached SOA Labels)',
    description:
      'Substitutes the account’s LUT_Accnts AccountNoAlt (CAN / Alt Account No.) in place of the primary AccountNo across all generated RFP print outputs and live RFP particulars previews. Falls back to primary AccountNo if AccountNoAlt is blank.',
  },
  {
    type: 'CUSTOM_BILLER_NOTE',
    label: 'Biller Operational Note · Reference Rule',
    shortLabel: 'Operational Reference',
    defaultScope: 'Admin & Operations Reference',
    description:
      'Documents a tracked biller-specific handling exception or operational instruction in the Admin Special Rules registry.',
  },
];

export const SPECIAL_RULE_TYPE_BY_KEY: Record<SpecialRuleType, SpecialRuleTypeMeta> =
  SPECIAL_RULE_TYPES.reduce(
    (acc, item) => {
      acc[item.type] = item;
      return acc;
    },
    {} as Record<SpecialRuleType, SpecialRuleTypeMeta>
  );

export interface SpecialRuleRecord {
  /** 1-indexed sheet row (>= 2 when persisted in Special_Rules; 0 when using built-in default before first save). */
  rowIndex: number;
  ruleId: string;
  ruleName: string;
  ruleType: SpecialRuleType;
  targetBiller: string;
  scope: string;
  enabled: boolean;
  priority: number;
  configJson: string;
  notes: string;
  updatedBy: string;
  updatedAt: string;
  /** True for seeded system defaults like RULE-BWD-ALT-ACCT. */
  isBuiltInDefault?: boolean;
  /** True when backed by an actual row in the Special_Rules Google Sheet tab. */
  isPersisted?: boolean;
}

export type BuiltInSystemRuleCategory =
  | 'RFP & Print'
  | 'Online & Multi-Month'
  | 'SOA & Advances'
  | 'Reports & Archive'
  | 'Governance & Access';

export interface BuiltInSystemRule {
  id: string;
  title: string;
  category: BuiltInSystemRuleCategory;
  moduleLabel: string;
  summary: string;
  enforcement: string;
}
