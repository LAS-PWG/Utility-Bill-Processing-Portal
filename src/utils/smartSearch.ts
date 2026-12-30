/**
 * Shared Portal-Wide Smart Search Engine (Zero-dependency, <1ms per 1,000 rows)
 *
 * Supported operators (100% backward-compatible with ordinary typing):
 *  - Contains (default):    meralco
 *  - Combination (AND):     meralco dec 2026   |  "general trias" dec  |  meralco AND dec
 *  - Multi / OR:            C562-282-197, E801-802-707-1  |  meralco OR maynilad  |  a | b
 *  - Exclude (NOT):         dec 2026 -paid -cancel  |  !TNADC  |  TNADC NOT meralco
 *  - Presence (HAS / NO):   HAS rfp NO cv  |  NO link  |  HAS arrear  |  HAS can  |  MISSING or
 *  - Amount Comparisons:    <100  |  >10000  |  >=500  |  <=200  |  500..2000  |  amount>5000
 *  - Due-Date Urgency:      overdue  |  due:today  |  due:3d  |  due:week  |  due:14d
 *  - Field Prefixes:        dev:TNADC  biller:meralco  site:PVS  month:dec  year:2026  rfp:000480  cv:1234  status:paid  sme:streetlights
 */

export interface SmartSearchTarget {
  /** Combined lowercase-friendly text across all searchable fields (including alt/linked accounts). */
  haystack: string;
  /** Optional named field map for prefix filters like dev:, biller:, site:, month:, year:, rfp:, cv:, status:, type:, sme:, acc:. */
  fields?: Partial<Record<string, string | undefined | null>>;
  /** Optional boolean presence flags for HAS <flag> / NO <flag> (e.g., rfp, cv, or, link, arrear, online, paid, deferred, contested, can, fee). */
  flags?: Partial<Record<string, boolean | undefined>>;
  /** Optional numeric peso amount for >, >=, <, <=, and min..max range queries. */
  amount?: number | null;
  /** Optional ISO YYYY-MM-DD due date for overdue / due:today / due:week / due:Nd queries. */
  dueDateIso?: string | null;
  /** When true, overdue / due:* urgency filters treat the record as already settled/closed. */
  isSettledOrClosed?: boolean;
}

type SmartPredicate =
  | { kind: 'text'; value: string; negate: boolean }
  | { kind: 'field'; field: string; value: string; negate: boolean }
  | { kind: 'flag'; flag: string; expected: boolean }
  | { kind: 'amount_cmp'; op: '>' | '>=' | '<' | '<='; value: number; negate: boolean }
  | { kind: 'amount_range'; min: number; max: number; negate: boolean }
  | { kind: 'due'; mode: 'overdue' | 'within_days'; days?: number; negate: boolean };

export interface CompiledSmartSearch {
  isEmpty: boolean;
  raw: string;
  /** OR branches — a record matches if ANY branch has ALL of its predicates satisfied. */
  branches: SmartPredicate[][];
}

export const SMART_SEARCH_TOOLTIP =
  'Smart Search: space = AND · comma / OR = multi-account · -word / NOT = exclude · HAS/NO rfp,cv,or,link,arrear,can · <100 / >10000 / 500..2000 · overdue / due:week · dev: / site: / month:';

export const SMART_SEARCH_CHEATSHEET: Array<{ label: string; example: string; desc: string }> = [
  { label: 'Multi / OR', example: 'C562-282-197, E801-802-707-1', desc: 'Comma, OR, |, or paste Excel column' },
  { label: 'AND / Phrase', example: 'meralco "general trias" dec', desc: 'All terms must match' },
  { label: 'Exclude (NOT)', example: 'dec 2026 -paid -cancel', desc: 'Hide matching rows (-word, !word, NOT)' },
  { label: 'Presence', example: 'HAS rfp NO cv  ·  NO link', desc: 'rfp, cv, or, link, arrear, online, paid, deferred, contested, can, fee' },
  { label: 'Amount', example: '<100  ·  >10000  ·  500..2000', desc: 'Compare peso total (<, <=, >, >=, min..max)' },
  { label: 'Due Date', example: 'overdue  ·  due:today  ·  due:week', desc: 'Urgency filter (also due:3d, due:14d)' },
  { label: 'Field Prefix', example: 'dev:TNADC site:PVS month:dec', desc: 'dev:, biller:, site:, month:, year:, rfp:, cv:, status:, sme:, acc:' },
];

let _cachedRawQuery = '';
let _cachedCompiled: CompiledSmartSearch = { isEmpty: true, raw: '', branches: [] };

/**
 * Memoized wrapper around compileSmartSearch for O(1) reuse inside .filter() loops.
 */
export function compileSmartSearchCached(rawQuery: string | undefined | null): CompiledSmartSearch {
  const key = rawQuery || '';
  if (key === _cachedRawQuery) return _cachedCompiled;
  _cachedRawQuery = key;
  _cachedCompiled = compileSmartSearch(key);
  return _cachedCompiled;
}

const FIELD_ALIAS_MAP: Record<string, string> = {
  dev: 'dev',
  developer: 'dev',
  company: 'dev',
  biller: 'biller',
  payee: 'biller',
  provider: 'biller',
  site: 'site',
  project: 'site',
  month: 'month',
  mo: 'month',
  year: 'year',
  yr: 'year',
  rfp: 'rfp',
  cv: 'cv',
  status: 'status',
  stage: 'status',
  type: 'type',
  sme: 'sme',
  smetype: 'sme',
  acc: 'acc',
  acct: 'acc',
  account: 'acc',
  can: 'acc',
  soa: 'soa',
  ref: 'ref',
  fund: 'fund',
};

const FLAG_ALIAS_MAP: Record<string, string> = {
  rfp: 'rfp',
  cv: 'cv',
  or: 'or',
  receipt: 'or',
  link: 'link',
  scan: 'link',
  bill: 'link',
  arrear: 'arrear',
  arrears: 'arrear',
  online: 'online',
  paid: 'paid',
  deferred: 'deferred',
  defer: 'deferred',
  hold: 'deferred',
  contested: 'contested',
  contest: 'contested',
  can: 'can',
  alt: 'can',
  fee: 'fee',
  fees: 'fee',
};

function getLocalTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function addDaysIso(baseIso: string, days: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(baseIso);
  if (!m) return baseIso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  return d.toISOString().slice(0, 10);
}

function parseNumericLiteral(raw: string): number | null {
  const cleaned = raw.replace(/[₱,\s]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/**
 * Splits a single OR-branch into tokens while respecting double quotes ("general trias").
 */
function tokenizeBranch(branchText: string): string[] {
  const tokens: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(branchText)) !== null) {
    const val = (match[1] ?? match[2] ?? '').trim();
    if (val) tokens.push(val);
  }
  return tokens;
}

/**
 * Splits raw query into OR branches on `,`, `;`, `|`, newlines, or standalone `OR` (outside quotes).
 */
function splitIntoOrBranches(raw: string): string[] {
  const branches: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (!inQuotes && (ch === ',' || ch === ';' || ch === '|' || ch === '\n' || ch === '\r')) {
      if (current.trim()) branches.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim()) branches.push(current.trim());

  // Also split on standalone uppercase/lowercase ` OR ` outside quotes
  const expanded: string[] = [];
  for (const b of branches) {
    const parts = b.split(/\s+\bOR\b\s+/i).map((p) => p.trim()).filter(Boolean);
    expanded.push(...parts);
  }
  return expanded;
}

export function compileSmartSearch(rawQuery: string | undefined | null): CompiledSmartSearch {
  const raw = (rawQuery || '').trim();
  if (!raw) {
    return { isEmpty: true, raw: '', branches: [] };
  }

  const branchTexts = splitIntoOrBranches(raw);
  const branches: SmartPredicate[][] = [];

  for (const bText of branchTexts) {
    const tokens = tokenizeBranch(bText);
    const preds: SmartPredicate[] = [];
    let pendingNegate = false;
    let pendingFlagMode: 'has' | 'no' | null = null;

    for (let i = 0; i < tokens.length; i += 1) {
      let tok = tokens[i];
      const tokUpper = tok.toUpperCase();

      if (tokUpper === 'AND') {
        continue;
      }
      if (tokUpper === 'NOT') {
        pendingNegate = true;
        continue;
      }
      if (tokUpper === 'HAS') {
        pendingFlagMode = 'has';
        continue;
      }
      if (tokUpper === 'NO' || tokUpper === 'MISSING' || tokUpper === 'WITHOUT') {
        pendingFlagMode = 'no';
        continue;
      }

      if (pendingFlagMode) {
        const flagKey = FLAG_ALIAS_MAP[tok.toLowerCase()];
        if (flagKey) {
          preds.push({
            kind: 'flag',
            flag: flagKey,
            expected: pendingFlagMode === 'has' ? !pendingNegate : pendingNegate,
          });
          pendingFlagMode = null;
          pendingNegate = false;
          continue;
        }
        // Unknown flag keyword -> fall back to text match for both words
        pendingFlagMode = null;
      }

      let negate = pendingNegate;
      pendingNegate = false;

      if ((tok.startsWith('-') || tok.startsWith('!')) && tok.length > 1) {
        negate = !negate;
        tok = tok.slice(1);
      }

      const lower = tok.toLowerCase();

      // 1. Due-date urgency shortcuts: overdue, due:today, due:week, due:3d
      if (lower === 'overdue') {
        preds.push({ kind: 'due', mode: 'overdue', negate });
        continue;
      }
      if (lower.startsWith('due:')) {
        const dueArg = lower.slice(4);
        if (dueArg === 'overdue' || dueArg === 'past') {
          preds.push({ kind: 'due', mode: 'overdue', negate });
          continue;
        }
        if (dueArg === 'today' || dueArg === '0d') {
          preds.push({ kind: 'due', mode: 'within_days', days: 0, negate });
          continue;
        }
        if (dueArg === 'week' || dueArg === '7d') {
          preds.push({ kind: 'due', mode: 'within_days', days: 7, negate });
          continue;
        }
        const dayMatch = /^(\d+)d$/.exec(dueArg);
        if (dayMatch) {
          preds.push({ kind: 'due', mode: 'within_days', days: Number(dayMatch[1]), negate });
          continue;
        }
      }

      // 2. Amount range: 500..2000 or amount:500..2000
      const rangeMatch = /^(?:amount:|amt:)?([₱\d,.]+)\.\.([₱\d,.]+)$/i.exec(tok);
      if (rangeMatch) {
        const min = parseNumericLiteral(rangeMatch[1]);
        const max = parseNumericLiteral(rangeMatch[2]);
        if (min !== null && max !== null) {
          preds.push({
            kind: 'amount_range',
            min: Math.min(min, max),
            max: Math.max(min, max),
            negate,
          });
          continue;
        }
      }

      // 3. Amount comparisons: >10000, >=500, <100, <=50, amount>5000
      const cmpMatch = /^(?:amount|amt)?(>=|<=|>|<)([₱\d,.]+)$/i.exec(tok);
      if (cmpMatch) {
        const num = parseNumericLiteral(cmpMatch[2]);
        if (num !== null) {
          preds.push({
            kind: 'amount_cmp',
            op: cmpMatch[1] as '>' | '>=' | '<' | '<=',
            value: num,
            negate,
          });
          continue;
        }
      }

      // 4. Presence shorthand: has:rfp / no:cv
      if (lower.startsWith('has:') || lower.startsWith('no:')) {
        const isHas = lower.startsWith('has:');
        const flagName = FLAG_ALIAS_MAP[lower.slice(isHas ? 4 : 3)];
        if (flagName) {
          preds.push({
            kind: 'flag',
            flag: flagName,
            expected: isHas ? !negate : negate,
          });
          continue;
        }
      }

      // 5. Targeted field prefix: dev:TNADC, biller:meralco, site:PVS, month:dec, etc.
      const colonIdx = tok.indexOf(':');
      if (colonIdx > 0 && colonIdx < tok.length - 1) {
        const rawPrefix = tok.slice(0, colonIdx).toLowerCase();
        const canonicalField = FIELD_ALIAS_MAP[rawPrefix];
        if (canonicalField) {
          const fieldVal = tok.slice(colonIdx + 1).toLowerCase();
          if (fieldVal) {
            preds.push({ kind: 'field', field: canonicalField, value: fieldVal, negate });
            continue;
          }
        }
      }

      // 6. Standard contains text predicate
      preds.push({ kind: 'text', value: lower, negate });
    }

    if (preds.length > 0) {
      branches.push(preds);
    }
  }

  return {
    isEmpty: branches.length === 0,
    raw,
    branches,
  };
}

export function matchesSmartSearch(
  compiled: CompiledSmartSearch,
  target: SmartSearchTarget
): boolean {
  if (compiled.isEmpty) return true;
  const hayLower = (target.haystack || '').toLowerCase();
  let todayIsoCache: string | null = null;

  for (const branch of compiled.branches) {
    let branchOk = true;
    for (const pred of branch) {
      let ok = false;
      switch (pred.kind) {
        case 'text': {
          let found = hayLower.includes(pred.value);
          if (!found) {
            const compact = pred.value.replace(/[^a-z0-9]/g, '');
            if (compact.length >= 4 && compact !== pred.value) {
              found = hayLower.includes(compact);
            }
          }
          ok = pred.negate ? !found : found;
          break;
        }
        case 'field': {
          const fieldRaw = target.fields?.[pred.field];
          const source =
            fieldRaw !== undefined && fieldRaw !== null ? String(fieldRaw).toLowerCase() : hayLower;
          let found = source.includes(pred.value);
          if (!found && pred.field === 'acc') {
            const compact = pred.value.replace(/[^a-z0-9]/g, '');
            if (compact.length >= 4 && compact !== pred.value) {
              found = source.includes(compact);
            }
          }
          ok = pred.negate ? !found : found;
          break;
        }
        case 'flag': {
          const val = target.flags?.[pred.flag];
          // If the workbench didn't supply this flag, treat as false
          ok = Boolean(val) === pred.expected;
          break;
        }
        case 'amount_cmp': {
          const amt = target.amount;
          if (amt === null || amt === undefined || !Number.isFinite(amt)) {
            ok = false;
          } else {
            const cmp =
              pred.op === '>'
                ? amt > pred.value
                : pred.op === '>='
                ? amt >= pred.value
                : pred.op === '<'
                ? amt < pred.value
                : amt <= pred.value;
            ok = pred.negate ? !cmp : cmp;
          }
          break;
        }
        case 'amount_range': {
          const amt = target.amount;
          if (amt === null || amt === undefined || !Number.isFinite(amt)) {
            ok = false;
          } else {
            const inRange = amt >= pred.min && amt <= pred.max;
            ok = pred.negate ? !inRange : inRange;
          }
          break;
        }
        case 'due': {
          const due = (target.dueDateIso || '').trim();
          if (target.isSettledOrClosed || !/^\d{4}-\d{2}-\d{2}$/.test(due)) {
            ok = pred.negate;
          } else {
            if (!todayIsoCache) todayIsoCache = getLocalTodayIso();
            if (pred.mode === 'overdue') {
              const isOverdue = due < todayIsoCache;
              ok = pred.negate ? !isOverdue : isOverdue;
            } else {
              const limitIso = addDaysIso(todayIsoCache, pred.days ?? 7);
              const isSoon = due >= todayIsoCache && due <= limitIso;
              ok = pred.negate ? !isSoon : isSoon;
            }
          }
          break;
        }
      }
      if (!ok) {
        branchOk = false;
        break;
      }
    }
    if (branchOk) return true;
  }

  return false;
}

/**
 * Normalizes multi-line Excel/Sheets column pastes into a comma-separated OR query
 * so pasting 10 account numbers straight into a single-line search box works cleanly.
 */
export function normalizeSmartSearchPaste(pastedText: string): string | null {
  if (!/[\r\n\t]/.test(pastedText)) return null;
  const parts = pastedText
    .split(/[\r\n\t]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= 1) return null;
  return parts.join(', ');
}
