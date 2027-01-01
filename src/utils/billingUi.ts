import { parseSheetDateToIso } from '../services/billingService';

export interface DueUrgency {
  kind: 'overdue' | 'today' | 'soon';
  label: string;
}

function getLocalTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseIsoToUtcDayMs(iso: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

const MONTH_ABBR = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseDateParts(raw: string | undefined): { year: number; month: number; day: number } | null {
  const s = (raw || '').trim();
  if (!s) return null;

  // Shorthand: "t" or "today" -> current local date
  if (/^(?:t|today)$/i.test(s)) {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1, day: now.getDate() };
  }

  // ISO YYYY-MM-DD, YYYY/MM/DD, YYYY.MM.DD (or ISO timestamp)
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/.exec(s);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
    return null;
  }

  // MM-DD-YYYY, MM/DD/YYYY, MM.DD.YYYY, MM DD YYYY, and 2-digit year variants (MM-DD-YY, M/D/YY)
  const mdy = /^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{2}|\d{4})(?:\s.*)?$/.exec(s);
  if (mdy) {
    const month = Number(mdy[1]);
    const day = Number(mdy[2]);
    const year = mdy[3].length === 2 ? 2000 + Number(mdy[3]) : Number(mdy[3]);
    if (isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
    return null;
  }

  // Shorthand month/day without year: M/D, M-D, M.D, M D (assumes current local year)
  const md = /^(\d{1,2})[-/.\s](\d{1,2})$/.exec(s);
  if (md) {
    const year = new Date().getFullYear();
    const month = Number(md[1]);
    const day = Number(md[2]);
    if (isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
    return null;
  }

  // 4-digit compact numeric: MMDD (assumes current local year; safe vs years like 2026 since month <= 12)
  const compact4 = /^(\d{4})$/.exec(s);
  if (compact4) {
    const digits = compact4[1];
    const year = new Date().getFullYear();
    const month = Number(digits.slice(0, 2));
    const day = Number(digits.slice(2, 4));
    if (isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
    return null;
  }

  // 6-digit compact numeric: MMDDYY -> 20YY-MM-DD
  const compact6 = /^(\d{6})$/.exec(s);
  if (compact6) {
    const digits = compact6[1];
    const month = Number(digits.slice(0, 2));
    const day = Number(digits.slice(2, 4));
    const year = 2000 + Number(digits.slice(4, 6));
    if (isValidCalendarDate(year, month, day)) {
      return { year, month, day };
    }
    return null;
  }

  // 8-digit compact numeric: MMDDYYYY or YYYYMMDD
  const compact8 = /^(\d{8})$/.exec(s);
  if (compact8) {
    const digits = compact8[1];
    if (digits.startsWith('19') || digits.startsWith('20')) {
      const year = Number(digits.slice(0, 4));
      const month = Number(digits.slice(4, 6));
      const day = Number(digits.slice(6, 8));
      if (isValidCalendarDate(year, month, day)) {
        return { year, month, day };
      }
    } else {
      const month = Number(digits.slice(0, 2));
      const day = Number(digits.slice(2, 4));
      const year = Number(digits.slice(4, 8));
      if (isValidCalendarDate(year, month, day)) {
        return { year, month, day };
      }
    }
    return null;
  }

  // Fallback via parseSheetDateToIso (handles "Dec 15, 2026", "2026-Dec-15", etc.)
  const fallbackIso = parseSheetDateToIso(s);
  if (fallbackIso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fallbackIso);
    if (m) {
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (isValidCalendarDate(year, month, day)) {
        return { year, month, day };
      }
    }
  }

  return null;
}

/**
 * Returns true if the input string parses into a real calendar date.
 */
export function isValidDateInput(raw: string | undefined): boolean {
  return parseDateParts(raw) !== null;
}

/**
 * Steps an ISO `YYYY-MM-DD` date by `deltaDays` (or from today if blank/invalid).
 */
export function stepIsoDateDays(raw: string | undefined, deltaDays: number): string {
  const parts = parseDateParts(raw);
  const base = parts
    ? new Date(Date.UTC(parts.year, parts.month - 1, parts.day))
    : (() => {
        const now = new Date();
        return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
      })();
  base.setUTCDate(base.getUTCDate() + deltaDays);
  const y = base.getUTCFullYear();
  const m = String(base.getUTCMonth() + 1).padStart(2, '0');
  const d = String(base.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Converts a date string to `MM-DD-YYYY` for consistent numeric date inputs.
 */
export function formatDateInputMmDdYyyy(raw: string | undefined): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const parts = parseDateParts(s);
  if (!parts) return s;
  return `${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}-${parts.year}`;
}

/**
 * Compact `MMM-DD` format (e.g., `Jan-01`, `Feb-14`) for space-constrained Half-Letter ledgers.
 */
export function formatShortMonthDay(raw: string | undefined): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const parts = parseDateParts(s);
  if (!parts) return s;
  const mon = MONTH_ABBR[parts.month - 1] || String(parts.month).padStart(2, '0');
  return `${mon}-${String(parts.day).padStart(2, '0')}`;
}

/**
 * Parses `MM-DD-YYYY` (or ISO / slash / compact numeric / shorthand) into canonical `YYYY-MM-DD` for storage and sorting.
 */
export function parseDateInputToIso(raw: string | undefined): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const parts = parseDateParts(s);
  if (!parts) return s;
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/**
 * Formats any date string into human-readable `MMM DD, YYYY` (e.g. `Dec 15, 2026`) for all view/table displays.
 */
export function formatDisplayDate(raw: string | undefined): string {
  const s = (raw || '').trim();
  if (!s) return '';
  const parts = parseDateParts(s);
  if (!parts) return s;
  const mon = MONTH_ABBR[parts.month - 1];
  if (!mon) return s;
  return `${mon} ${String(parts.day).padStart(2, '0')}, ${parts.year}`;
}

/**
 * Classifies a due date into overdue, due today, or due within 3 calendar days.
 */
export function getDueDateUrgency(dueDateRaw: string | undefined): DueUrgency | null {
  const iso = parseDateInputToIso(dueDateRaw);
  if (!iso) return null;
  const dueMs = parseIsoToUtcDayMs(iso);
  const todayMs = parseIsoToUtcDayMs(getLocalTodayIso());
  if (dueMs === null || todayMs === null) return null;

  const diffDays = Math.round((dueMs - todayMs) / 86_400_000);
  if (diffDays < 0) {
    return { kind: 'overdue', label: 'Overdue' };
  }
  if (diffDays === 0) {
    return { kind: 'today', label: 'Due today' };
  }
  if (diffDays <= 3) {
    return { kind: 'soon', label: `Due in ${diffDays}d` };
  }
  return null;
}

export function isUrgentDueDate(dueDateRaw: string | undefined): boolean {
  return getDueDateUrgency(dueDateRaw) !== null;
}

export function getTodayIsoDate(): string {
  return getLocalTodayIso();
}

/**
 * Checks whether a raw/ISO date falls within an inclusive [fromIso, toIso] range (YYYY-MM-DD).
 * When both bounds are empty, returns true.
 */
export function matchesIsoDateRange(
  rawDate: string | undefined,
  fromIso: string,
  toIso: string
): boolean {
  const from = fromIso.trim();
  const to = toIso.trim();
  if (!from && !to) return true;
  const iso = parseDateInputToIso(rawDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  if (from && iso < from) return false;
  if (to && iso > to) return false;
  return true;
}

export const DEVELOPER_DISPLAY_NAME_MAP: Record<string, string> = {
  TNADC: 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORP': 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORP.': 'The New Apec Development Corporation',
  'THE NEW APEC DEVELOPMENT CORPORATION': 'The New Apec Development Corporation',
  CDC: 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORP': 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORP.': 'Cumberland Development Corporation',
  'CUMBERLAND DEVELOPMENT CORPORATION': 'Cumberland Development Corporation',
  ALC: 'Amanaland Corporation',
  'AMANALAND CORP': 'Amanaland Corporation',
  'AMANALAND CORP.': 'Amanaland Corporation',
  'AMANALAND CORPORATION': 'Amanaland Corporation',
};

export function resolveDeveloperDisplayName(rawDev: string | undefined, emptyFallback = ''): string {
  const trimmed = (rawDev || '').trim();
  if (!trimmed) return emptyFallback;
  return DEVELOPER_DISPLAY_NAME_MAP[trimmed.toUpperCase()] || trimmed;
}

export function formatPeso(value: number | string | null | undefined, withSymbol = true): string {
  if (value === null || value === undefined || value === '') return '';
  let num: number;
  if (typeof value === 'number') {
    num = value;
  } else {
    const cleaned = String(value).replace(/[₱,\s]/g, '');
    num = Number(cleaned);
  }
  if (!Number.isFinite(num)) return '';
  const safe = Object.is(num, -0) || Math.abs(num) < 0.0005 ? 0 : num;
  const formatted = Math.abs(safe).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (!withSymbol) return safe < 0 ? `-${formatted}` : formatted;
  return safe < 0 ? `-₱${formatted}` : `₱${formatted}`;
}

export function escapeCsvCell(value: string | number | undefined | null): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Downloads a UTF-8 BOM CSV file from tabular headers and rows.
 */
export function exportRowsToCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number>>
): void {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
