import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  BuiltInSystemRuleCategory,
  SPECIAL_RULES_SHEET_NAME,
  SPECIAL_RULE_TYPES,
  SPECIAL_RULE_TYPE_BY_KEY,
  SpecialRuleRecord,
  SpecialRuleType,
} from '../types/specialRules';
import { BillingWorkspaceSnapshot } from '../types/billing';
import { DatabaseConfig } from '../services/sheetsDatabase';
import {
  fetchBillingWorkspaceSnapshot,
  getCachedBillingSnapshot,
} from '../services/billingService';
import {
  deleteSpecialRule,
  fetchSpecialRules,
  saveSpecialRule,
} from '../services/specialRulesService';
import {
  BUILT_IN_SYSTEM_RULES,
  matchesSpecialRuleBiller,
} from '../utils/specialRulesEngine';

interface SpecialRulesAdminPanelProps {
  currentUser: PortalUser;
  dbConfig: DatabaseConfig;
  canManage: boolean;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
}

const SYSTEM_RULE_CATEGORIES: Array<'ALL' | BuiltInSystemRuleCategory> = [
  'ALL',
  'RFP & Print',
  'Online & Multi-Month',
  'SOA & Advances',
  'Reports & Archive',
  'Governance & Access',
];

interface RuleFormState {
  mode: 'create' | 'edit';
  rowIndex: number;
  isPersisted: boolean;
  isBuiltInDefault: boolean;
  ruleId: string;
  ruleName: string;
  ruleType: SpecialRuleType;
  targetBiller: string;
  scope: string;
  enabled: boolean;
  priority: string;
  notes: string;
}

export function SpecialRulesAdminPanel({
  currentUser,
  dbConfig,
  canManage,
  onRequestConfirm,
}: SpecialRulesAdminPanelProps) {
  const [rules, setRules] = useState<SpecialRuleRecord[]>([]);
  const [sheetExists, setSheetExists] = useState<boolean>(false);
  const [snapshot, setSnapshot] = useState<BillingWorkspaceSnapshot | null>(() =>
    getCachedBillingSnapshot(dbConfig)
  );
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [activeSubView, setActiveSubView] = useState<'all' | 'configurable' | 'system'>('all');
  const [ruleSearch, setRuleSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [sysCategory, setSysCategory] = useState<'ALL' | BuiltInSystemRuleCategory>('ALL');

  const [editor, setEditor] = useState<RuleFormState | null>(null);

  const loadRulesAndContext = useCallback(
    async (forceRefresh = false) => {
      setIsLoading(true);
      setError(null);
      try {
        const [rulesRes, snapRes] = await Promise.all([
          fetchSpecialRules(dbConfig),
          fetchBillingWorkspaceSnapshot(dbConfig, undefined, { forceRefresh }).catch(
            () => getCachedBillingSnapshot(dbConfig)
          ),
        ]);
        setRules(rulesRes.rules);
        setSheetExists(rulesRes.sheetExists);
        if (snapRes) setSnapshot(snapRes);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load special rules.');
      } finally {
        setIsLoading(false);
      }
    },
    [dbConfig]
  );

  useEffect(() => {
    void loadRulesAndContext(false);
  }, [loadRulesAndContext]);

  // Distinct biller suggestions from LUT_Billers + LUT_Accnts + LUT_Dropdown
  const billerSuggestions = useMemo(() => {
    const set = new Set<string>(['Bocaue Water District']);
    if (snapshot) {
      for (const b of snapshot.billers || []) {
        if (b.billerName) set.add(b.billerName.trim());
        if (b.legalPayeeName) set.add(b.legalPayeeName.trim());
      }
      for (const a of snapshot.accountLookups || []) {
        if (a.payee) set.add(a.payee.trim());
      }
      for (const pm of snapshot.payMethodLookups || []) {
        if (pm.payee) set.add(pm.payee.trim());
      }
    }
    return Array.from(set)
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
  }, [snapshot]);

  // Live LUT_Accnts coverage check for RFP_PRINT_USE_ALT_ACCOUNT rules
  const coverageByRuleId = useMemo(() => {
    const map = new Map<
      string,
      { totalAccounts: number; withAltCount: number; missingAltCount: number }
    >();
    const accounts = snapshot?.masterAccounts || [];
    if (accounts.length === 0) return map;

    for (const rule of rules) {
      if (rule.ruleType !== 'RFP_PRINT_USE_ALT_ACCOUNT') continue;
      let totalAccounts = 0;
      let withAltCount = 0;
      for (const acct of accounts) {
        if (matchesSpecialRuleBiller(rule.targetBiller, [acct.biller], snapshot?.billers)) {
          totalAccounts++;
          const alt = (acct.currentAccountNoAlt || '').trim();
          if (alt && alt !== '-' && alt !== '—' && alt !== '0') {
            withAltCount++;
          }
        }
      }
      map.set(rule.ruleId, {
        totalAccounts,
        withAltCount,
        missingAltCount: totalAccounts - withAltCount,
      });
    }
    return map;
  }, [rules, snapshot]);

  const filteredCustomRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    return rules.filter((r) => {
      if (statusFilter === 'enabled' && !r.enabled) return false;
      if (statusFilter === 'disabled' && r.enabled) return false;
      if (!q) return true;
      const hay = [r.ruleId, r.ruleName, r.targetBiller, r.scope, r.notes, r.ruleType]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [rules, ruleSearch, statusFilter]);

  const filteredSystemRules = useMemo(() => {
    const q = ruleSearch.trim().toLowerCase();
    return BUILT_IN_SYSTEM_RULES.filter((r) => {
      if (sysCategory !== 'ALL' && r.category !== sysCategory) return false;
      if (!q) return true;
      const hay = [r.id, r.title, r.category, r.moduleLabel, r.summary, r.enforcement]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [ruleSearch, sysCategory]);

  const activeCustomCount = rules.filter((r) => r.enabled).length;

  const openCreateEditor = () => {
    const defaultMeta = SPECIAL_RULE_TYPE_BY_KEY.RFP_PRINT_USE_ALT_ACCOUNT;
    setEditor({
      mode: 'create',
      rowIndex: 0,
      isPersisted: false,
      isBuiltInDefault: false,
      ruleId: '',
      ruleName: '',
      ruleType: 'RFP_PRINT_USE_ALT_ACCOUNT',
      targetBiller: '',
      scope: defaultMeta.defaultScope,
      enabled: true,
      priority: '20',
      notes: '',
    });
  };

  const openEditEditor = (rule: SpecialRuleRecord) => {
    setEditor({
      mode: 'edit',
      rowIndex: rule.rowIndex,
      isPersisted: Boolean(rule.isPersisted),
      isBuiltInDefault: Boolean(rule.isBuiltInDefault),
      ruleId: rule.ruleId,
      ruleName: rule.ruleName,
      ruleType: rule.ruleType,
      targetBiller: rule.targetBiller,
      scope: rule.scope,
      enabled: rule.enabled,
      priority: String(rule.priority || 50),
      notes: rule.notes,
    });
  };

  const handleToggleRule = (rule: SpecialRuleRecord) => {
    if (!canManage) return;
    const nextEnabled = !rule.enabled;
    onRequestConfirm({
      title: `${nextEnabled ? 'Enable' : 'Disable'} Special Rule?`,
      description: `${nextEnabled ? 'Enable' : 'Disable'} "${rule.ruleName}" for ${
        rule.targetBiller || 'matching billers'
      }?`,
      details: [
        `Rule ID: ${rule.ruleId}`,
        `Target Biller: ${rule.targetBiller || '—'}`,
        `Action: ${SPECIAL_RULE_TYPE_BY_KEY[rule.ruleType]?.label || rule.ruleType}`,
        `Storage: ${SPECIAL_RULES_SHEET_NAME} (auto-created if missing) + Audit_Change_Log`,
      ],
      confirmLabel: nextEnabled ? 'Enable Rule' : 'Disable Rule',
      tone: nextEnabled ? 'primary' : 'danger',
      onConfirm: async () => {
        setIsSaving(true);
        setError(null);
        setNotice(null);
        try {
          await saveSpecialRule(
            dbConfig,
            {
              rowIndex: rule.rowIndex,
              isPersisted: rule.isPersisted,
              ruleId: rule.ruleId,
              ruleName: rule.ruleName,
              ruleType: rule.ruleType,
              targetBiller: rule.targetBiller,
              scope: rule.scope,
              enabled: nextEnabled,
              priority: rule.priority,
              configJson: rule.configJson,
              notes: rule.notes,
            },
            currentUser.username
          );
          await loadRulesAndContext(true);
          setNotice(
            `Rule "${rule.ruleName}" is now ${nextEnabled ? 'ENABLED' : 'DISABLED'} and saved to ${SPECIAL_RULES_SHEET_NAME}.`
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to update rule status.');
        } finally {
          setIsSaving(false);
        }
      },
    });
  };

  const handleDeleteRule = (rule: SpecialRuleRecord) => {
    if (!canManage || !rule.isPersisted || rule.isBuiltInDefault) return;
    onRequestConfirm({
      title: 'Delete Special Rule?',
      description: `Permanently delete "${rule.ruleName}" (${rule.ruleId}) from ${SPECIAL_RULES_SHEET_NAME}?`,
      details: [
        `Target Biller: ${rule.targetBiller || '—'}`,
        `Type: ${SPECIAL_RULE_TYPE_BY_KEY[rule.ruleType]?.shortLabel || rule.ruleType}`,
        'Logged automatically to Audit_Change_Log.',
      ],
      confirmLabel: 'Delete Rule',
      tone: 'danger',
      onConfirm: async () => {
        setIsSaving(true);
        setError(null);
        setNotice(null);
        try {
          await deleteSpecialRule(dbConfig, rule, currentUser.username);
          await loadRulesAndContext(true);
          setNotice(`Deleted rule "${rule.ruleName}".`);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to delete rule.');
        } finally {
          setIsSaving(false);
        }
      },
    });
  };

  const handleSubmitEditor = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editor || !canManage) return;
    const cleanBiller = editor.targetBiller.trim();
    const cleanName =
      editor.ruleName.trim() ||
      `${cleanBiller || 'Biller'} — ${
        SPECIAL_RULE_TYPE_BY_KEY[editor.ruleType]?.shortLabel || 'Special Rule'
      }`;
    if (!cleanBiller) {
      setError('Target Biller is required.');
      return;
    }

    const currentEditor = { ...editor, ruleName: cleanName, targetBiller: cleanBiller };
    onRequestConfirm({
      title: currentEditor.mode === 'create' ? 'Save New Special Rule?' : 'Update Special Rule?',
      description:
        currentEditor.mode === 'create'
          ? `Add "${currentEditor.ruleName}" for ${currentEditor.targetBiller} into ${SPECIAL_RULES_SHEET_NAME}?`
          : `Save changes to "${currentEditor.ruleName}" (${currentEditor.ruleId}) in ${SPECIAL_RULES_SHEET_NAME}?`,
      details: [
        `Rule Type: ${SPECIAL_RULE_TYPE_BY_KEY[currentEditor.ruleType]?.label}`,
        `Target Biller: ${currentEditor.targetBiller}`,
        `Status: ${currentEditor.enabled ? 'Active (Enabled)' : 'Disabled'}`,
        'Changes take effect immediately across RFP print files and are logged to Audit_Change_Log.',
      ],
      confirmLabel: currentEditor.mode === 'create' ? 'Save Rule' : 'Save Changes',
      tone: 'primary',
      onConfirm: async () => {
        setIsSaving(true);
        setError(null);
        setNotice(null);
        try {
          await saveSpecialRule(
            dbConfig,
            {
              rowIndex: currentEditor.rowIndex,
              isPersisted: currentEditor.isPersisted,
              ruleId: currentEditor.ruleId || undefined,
              ruleName: currentEditor.ruleName,
              ruleType: currentEditor.ruleType,
              targetBiller: currentEditor.targetBiller,
              scope:
                currentEditor.scope.trim() ||
                SPECIAL_RULE_TYPE_BY_KEY[currentEditor.ruleType]?.defaultScope ||
                '',
              enabled: currentEditor.enabled,
              priority: Number(currentEditor.priority) || 50,
              notes: currentEditor.notes,
            },
            currentUser.username
          );
          setEditor(null);
          await loadRulesAndContext(true);
          setNotice(`Saved special rule "${currentEditor.ruleName}" to ${SPECIAL_RULES_SHEET_NAME}.`);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Failed to save special rule.');
        } finally {
          setIsSaving(false);
        }
      },
    });
  };

  return (
    <section className="space-y-5">
      {/* KPI Strip */}
      <div className="grid grid-cols-2 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-white sm:grid-cols-4 sm:divide-x sm:divide-y-0">
        <div className="px-5 py-3.5">
          <p className="text-xs text-slate-500">Active Special Rules</p>
          <p className="mt-1 font-display text-2xl font-semibold text-indigo-700 tabular-nums">
            {activeCustomCount}
          </p>
        </div>
        <div className="px-5 py-3.5">
          <p className="text-xs text-slate-500">Configurable Rules</p>
          <p className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
            {rules.length}
          </p>
        </div>
        <div className="px-5 py-3.5">
          <p className="text-xs text-slate-500">Built-In System Rules</p>
          <p className="mt-1 font-display text-2xl font-semibold text-slate-900 tabular-nums">
            {BUILT_IN_SYSTEM_RULES.length}
          </p>
        </div>
        <div className="px-5 py-3.5">
          <p className="text-xs text-slate-500">Sheet Storage</p>
          <p className="mt-1.5 text-xs font-semibold text-slate-800">
            {sheetExists ? (
              <span className="inline-flex items-center gap-1 text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                {SPECIAL_RULES_SHEET_NAME} (Synced)
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-indigo-700">
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Default Active · Auto-Creates Tab on Save
              </span>
            )}
          </p>
        </div>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="rounded p-0.5 text-rose-500 hover:bg-rose-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900">
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          <span className="flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="rounded p-0.5 text-emerald-600 hover:bg-emerald-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Filter & Action Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-lg border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[220px]">
          <div className="inline-flex rounded-md border border-slate-200 bg-slate-50 p-0.5 text-xs">
            {(
              [
                { id: 'all', label: `All Rules (${rules.length + BUILT_IN_SYSTEM_RULES.length})` },
                { id: 'configurable', label: `Configurable (${rules.length})` },
                { id: 'system', label: `Built-In System (${BUILT_IN_SYSTEM_RULES.length})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveSubView(tab.id)}
                className={`rounded px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                  activeSubView === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={ruleSearch}
              onChange={(e) => setRuleSearch(e.target.value)}
              placeholder="Search rule name, biller, scope, ID..."
              className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-8 pr-7 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
            />
            {ruleSearch && (
              <button
                type="button"
                onClick={() => setRuleSearch('')}
                aria-label="Clear search"
                title="Clear search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {activeSubView !== 'system' && (
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'all' | 'enabled' | 'disabled')}
              aria-label="Filter configurable rules by status"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
            >
              <option value="all">All Statuses</option>
              <option value="enabled">Enabled Only</option>
              <option value="disabled">Disabled Only</option>
            </select>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void loadRulesAndContext(true)}
            disabled={isLoading || isSaving}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {canManage && (
            <button
              type="button"
              onClick={openCreateEditor}
              disabled={isSaving}
              className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Special Rule
            </button>
          )}
        </div>
      </div>

      {/* SECTION A: Configurable Biller & Print Rules */}
      {activeSubView !== 'system' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Configurable Biller &amp; Print Rules
              </h3>
              <p className="text-xs text-slate-500">
                Live exceptions applied automatically during RFP generation &amp; printing. Stored in{' '}
                <span className="font-mono text-slate-700">{SPECIAL_RULES_SHEET_NAME}</span>.
              </p>
            </div>
            {!canManage && (
              <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                View Only
              </span>
            )}
          </div>

          {filteredCustomRules.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
              No configurable special rules match the current filter.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3">
              {filteredCustomRules.map((rule) => {
                const typeMeta = SPECIAL_RULE_TYPE_BY_KEY[rule.ruleType];
                const coverage = coverageByRuleId.get(rule.ruleId);
                return (
                  <div
                    key={rule.ruleId}
                    className={`rounded-lg border bg-white p-4 transition-colors ${
                      rule.enabled
                        ? 'border-indigo-200/90'
                        : 'border-slate-200 opacity-75'
                    }`}
                  >
                    <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-start">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`inline-flex items-center rounded px-2 py-0.5 text-[10.5px] font-semibold ${
                              rule.enabled
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-slate-100 text-slate-600 border border-slate-200'
                            }`}
                          >
                            {rule.enabled ? 'Active' : 'Disabled'}
                          </span>
                          <span className="font-mono text-[11px] font-semibold text-slate-500">
                            {rule.ruleId}
                          </span>
                          <span className="rounded bg-indigo-50 px-2 py-0.5 text-[10.5px] font-semibold text-indigo-800 border border-indigo-200">
                            {typeMeta?.shortLabel || rule.ruleType}
                          </span>
                          {rule.isBuiltInDefault && (
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                              {rule.isPersisted ? 'Default · Customized' : 'Built-In Default'}
                            </span>
                          )}
                        </div>

                        <h4 className="text-sm font-semibold text-slate-900">{rule.ruleName}</h4>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                          <span>
                            <strong className="font-semibold text-slate-800">Biller:</strong>{' '}
                            {rule.targetBiller || '—'}
                          </span>
                          <span>
                            <strong className="font-semibold text-slate-800">Scope:</strong>{' '}
                            {rule.scope || typeMeta?.defaultScope}
                          </span>
                        </div>

                        {rule.notes && (
                          <p className="text-xs leading-relaxed text-slate-600">{rule.notes}</p>
                        )}

                        {coverage && (
                          <div className="pt-1 flex flex-wrap items-center gap-2 text-[11px]">
                            <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-slate-700 tabular-nums">
                              LUT_Accnts Matched: <strong>{coverage.totalAccounts}</strong>
                            </span>
                            <span className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-800 tabular-nums">
                              With Alt Account No.: <strong>{coverage.withAltCount}</strong>
                            </span>
                            {coverage.missingAltCount > 0 && (
                              <span className="rounded border border-amber-200 bg-amber-50 px-2 py-0.5 text-amber-800 tabular-nums">
                                Missing Alt (falls back to primary):{' '}
                                <strong>{coverage.missingAltCount}</strong>
                              </span>
                            )}
                          </div>
                        )}

                        <div className="pt-0.5 text-[11px] text-slate-400">
                          Priority #{rule.priority} · Updated by {rule.updatedBy || 'System'}{' '}
                          {rule.updatedAt ? `(${rule.updatedAt.slice(0, 10)})` : ''}
                        </div>
                      </div>

                      {canManage && (
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleToggleRule(rule)}
                            disabled={isSaving}
                            className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50 ${
                              rule.enabled
                                ? 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
                                : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                            }`}
                          >
                            <Power className="h-3.5 w-3.5" />
                            {rule.enabled ? 'Disable' : 'Enable'}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditEditor(rule)}
                            disabled={isSaving}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                            Edit
                          </button>
                          {rule.isPersisted && !rule.isBuiltInDefault && (
                            <button
                              type="button"
                              onClick={() => handleDeleteRule(rule)}
                              disabled={isSaving}
                              className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-white px-2.5 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Delete
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SECTION B: Built-In System & Processing Rules Catalog */}
      {activeSubView !== 'configurable' && (
        <div className="space-y-3 pt-1">
          <div className="flex flex-col justify-between gap-2 sm:flex-row sm:items-end">
            <div>
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <BookOpen className="h-4 w-4 text-slate-500" />
                Built-In System &amp; Processing Rules
              </h3>
              <p className="text-xs text-slate-500">
                Complete reference of every specific business, calculation, print, and governance
                rule enforced across the portal.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1">
              {SYSTEM_RULE_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => setSysCategory(cat)}
                  className={`rounded-md border px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    sysCategory === cat
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  {cat === 'ALL' ? 'All Categories' : cat}
                </button>
              ))}
            </div>
          </div>

          {filteredSystemRules.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-white p-8 text-center text-xs text-slate-500">
              No built-in system rules match the current search or category.
            </div>
          ) : (
            <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
              <div className="overflow-x-auto">
                <table className="min-w-full divide-y divide-slate-200 text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-4 py-2.5 text-left w-36">Category / ID</th>
                      <th className="px-4 py-2.5 text-left">Rule &amp; Behavior</th>
                      <th className="px-4 py-2.5 text-left w-52">Module &amp; Enforcement</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredSystemRules.map((sysRule) => (
                      <tr key={sysRule.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 align-top">
                          <span className="inline-block rounded bg-slate-100 px-2 py-0.5 text-[10.5px] font-semibold text-slate-700">
                            {sysRule.category}
                          </span>
                          <div className="mt-1 font-mono text-[10.5px] text-slate-400">
                            {sysRule.id}
                          </div>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-semibold text-slate-900">{sysRule.title}</div>
                          <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
                            {sysRule.summary}
                          </p>
                        </td>
                        <td className="px-4 py-3 align-top">
                          <div className="font-medium text-slate-800">{sysRule.moduleLabel}</div>
                          <div className="mt-0.5 text-[11px] text-slate-500">
                            {sysRule.enforcement}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Add / Edit Special Rule Modal */}
      {editor && canManage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
          aria-label={editor.mode === 'create' ? 'Add Special Rule' : 'Edit Special Rule'}
        >
          <form
            onSubmit={handleSubmitEditor}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl overflow-hidden"
          >
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  {editor.mode === 'create' ? 'Add Special Rule' : `Edit Special Rule · ${editor.ruleId}`}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Saved to <span className="font-mono">{SPECIAL_RULES_SHEET_NAME}</span> and applied
                  automatically across the portal.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3.5 px-5 py-4 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-700">Rule Type</label>
                <select
                  value={editor.ruleType}
                  onChange={(e) => {
                    const nextType = e.target.value as SpecialRuleType;
                    setEditor({
                      ...editor,
                      ruleType: nextType,
                      scope: SPECIAL_RULE_TYPE_BY_KEY[nextType]?.defaultScope || editor.scope,
                    });
                  }}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                >
                  {SPECIAL_RULE_TYPES.map((t) => (
                    <option key={t.type} value={t.type}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500">
                  {SPECIAL_RULE_TYPE_BY_KEY[editor.ruleType]?.description}
                </p>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700">
                  Target Biller <span className="text-rose-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  list="ubpp-special-rule-billers"
                  value={editor.targetBiller}
                  onChange={(e) => setEditor({ ...editor, targetBiller: e.target.value })}
                  placeholder="e.g. Bocaue Water District"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
                <datalist id="ubpp-special-rule-billers">
                  {billerSuggestions.map((b) => (
                    <option key={b} value={b} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700">Rule Name</label>
                <input
                  type="text"
                  value={editor.ruleName}
                  onChange={(e) => setEditor({ ...editor, ruleName: e.target.value })}
                  placeholder="Auto-filled from Biller & Rule Type if left blank"
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-semibold text-slate-700">Applies To / Scope</label>
                  <input
                    type="text"
                    value={editor.scope}
                    onChange={(e) => setEditor({ ...editor, scope: e.target.value })}
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-700">Priority</label>
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={editor.priority}
                    onChange={(e) => setEditor({ ...editor, priority: e.target.value })}
                    className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block font-semibold text-slate-700">Notes / Rationale</label>
                <textarea
                  rows={3}
                  value={editor.notes}
                  onChange={(e) => setEditor({ ...editor, notes: e.target.value })}
                  placeholder="Explain why this special rule is needed..."
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                />
              </div>

              <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800">
                <input
                  type="checkbox"
                  checked={editor.enabled}
                  onChange={(e) => setEditor({ ...editor, enabled: e.target.checked })}
                  className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
                />
                Rule Enabled (Active immediately across RFP print files)
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
              <button
                type="button"
                onClick={() => setEditor(null)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className="rounded-md bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
              >
                {isSaving ? 'Saving…' : editor.mode === 'create' ? 'Save Special Rule' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
