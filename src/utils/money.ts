/**
 * Currency, safe rounding, and CSV/HTML escaping utilities.
 * Section 14 & 17: Currency calculations use integer cents internally where practical
 * and round only at defined output boundaries.
 */

export function toCents(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  const num = typeof value === 'number' ? value : Number(String(value).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100);
}

export function fromCents(cents: number): number {
  if (!Number.isFinite(cents)) return 0;
  return Math.round(cents) / 100;
}

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function toNum(value: number | string | null | undefined): number {
  if (value === null || value === undefined || value === '') return 0;
  const n = typeof value === 'number' ? value : Number(String(value).replace(/[$,%\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

export function formatUSD(value: number | string | null | undefined, showDashOnZero = false): string {
  const num = toNum(value);
  if (showDashOnZero && Math.abs(num) < 0.005) return '—';
  const absFormatted = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(num));
  return num < -0.004 ? `-${absFormatted}` : absFormatted;
}

export function formatPercent(value: number | string | null | undefined, decimals = 1): string {
  const num = toNum(value);
  return `${num.toFixed(decimals)}%`;
}

export function escapeCSVCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  // Section 14: CSV formulas are escaped in exports
  const formulaSafe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(formulaSafe)) {
    return `"${formulaSafe.replace(/"/g, '""')}"`;
  }
  return formulaSafe;
}

export function escapeHTML(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
