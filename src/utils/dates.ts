/**
 * Date & America/New_York timezone utilities.
 * Section 17: Store dates as ISO calendar dates or UTC timestamps;
 * convert to America/New_York for due-day logic and display.
 */

export const APP_TIMEZONE = 'America/New_York';

export function getTodayNY(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: APP_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function getCurrentMonthNY(now: Date = new Date()): string {
  return getTodayNY(now).slice(0, 7);
}

export function formatDateNY(isoOrTimestamp: string | null | undefined): string {
  if (!isoOrTimestamp) return '—';
  const trimmed = String(isoOrTimestamp).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const [y, m, d] = trimmed.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
    return new Intl.DateTimeFormat('en-US', {
      timeZone: APP_TIMEZONE,
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    }).format(dt);
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed;
  return new Intl.DateTimeFormat('en-US', {
    timeZone: APP_TIMEZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  }).format(parsed);
}

export function formatDateTimeNY(isoTimestamp: string | null | undefined): string {
  if (!isoTimestamp) return '—';
  const parsed = new Date(isoTimestamp);
  if (Number.isNaN(parsed.getTime())) return String(isoTimestamp);
  return new Intl.DateTimeFormat('en-US', {
    timeZone: APP_TIMEZONE,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  }).format(parsed);
}

export function formatMonthLabel(ym: string): string {
  if (!/^\d{4}-\d{2}$/.test(ym)) return ym;
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, 15, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: APP_TIMEZONE,
    month: 'long',
    year: 'numeric',
  }).format(dt);
}

export function addMonthsYM(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  const ny = dt.getUTCFullYear();
  const nm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  return `${ny}-${nm}`;
}

export function addMonthsISO(isoDate: string, deltaMonths: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const targetYM = addMonthsYM(isoDate.slice(0, 7), deltaMonths);
  return advanceDueDateToMonth(isoDate, targetYM);
}

export function diffDaysISO(fromISO: string, toISO: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromISO) || !/^\d{4}-\d{2}-\d{2}$/.test(toISO)) return NaN;
  const a = Date.parse(`${fromISO}T00:00:00Z`);
  const b = Date.parse(`${toISO}T00:00:00Z`);
  return Math.round((b - a) / 86400000);
}

export function addDaysISO(isoDate: string, days: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function compareISODesc(a: string | undefined | null, b: string | undefined | null): number {
  const sa = (a ?? '').trim();
  const sb = (b ?? '').trim();
  if (sa === sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  return sb.localeCompare(sa);
}

export function compareISOAsc(a: string | undefined | null, b: string | undefined | null): number {
  return -compareISODesc(a, b);
}

/**
 * Advances an ISO due date to target YYYY-MM, preserving the day of month
 * (clamped to the last day of the target month).
 */
export function advanceDueDateToMonth(dueISO: string, targetYM: string): string {
  if (!/^\d{4}-\d{2}$/.test(targetYM)) return dueISO;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueISO)) return '';
  const origDay = Number(dueISO.slice(8, 10));
  const [y, m] = targetYM.split('-').map(Number);
  const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const clamped = Math.min(origDay, maxDay);
  return `${targetYM}-${String(clamped).padStart(2, '0')}`;
}
