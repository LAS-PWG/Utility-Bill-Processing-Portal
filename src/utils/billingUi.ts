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

/**
 * Classifies a due date into overdue, due today, or due within 3 calendar days.
 */
export function getDueDateUrgency(dueDateRaw: string | undefined): DueUrgency | null {
  const iso = parseSheetDateToIso(dueDateRaw);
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

function escapeCsvCell(value: string | number): string {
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
