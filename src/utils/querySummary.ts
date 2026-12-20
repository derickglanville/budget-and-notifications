import type { SqliteQueryResult } from '../services/api.ts';
import { formatPercent, formatUSD, round2 } from './money.ts';

export interface QueryNumericStat {
  column: string;
  label: string;
  sum: number;
  avg: number;
  min: number;
  max: number;
  count: number;
  isCurrency: boolean;
  isPercent: boolean;
}

export interface QueryStatusSegment {
  value: string;
  count: number;
  pct: number;
}

export interface QueryVisualBar {
  label: string;
  value: number;
  formattedValue: string;
  pctOfMax: number;
  pctOfTotal: number;
}

export interface SqliteQueryOutcomeSummary {
  rowCount: number;
  columnCount: number;
  elapsedMs: number;
  truncated: boolean;
  narrative: string;
  numericStats: QueryNumericStat[];
  primaryLabelCol: string | null;
  primaryMetricCol: string | null;
  visualBars: QueryVisualBar[];
  statusBreakdown: { column: string; segments: QueryStatusSegment[] } | null;
}

function prettifyColName(col: string): string {
  return col
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function isCurrencyColumn(col: string): boolean {
  const lower = col.toLowerCase();
  if (/(count|qty|num|year|month|day|apr|util|pct|percent|ratio|id)$/i.test(lower)) return false;
  return /(amount|amt|bal|fund|used|paid|due|limit|cost|price|int|prin|total|cash|diff|spend|deposit|deduct)/i.test(lower);
}

function isPercentColumn(col: string): boolean {
  return /(apr|util|pct|percent|rate)/i.test(col);
}

/**
 * Computes rich numeric, status, visual-bar, and narrative metrics from any SQLite SELECT result.
 */
export function summarizeSqliteQueryOutcome(result: SqliteQueryResult): SqliteQueryOutcomeSummary {
  const { columns, rows, rowCount, elapsedMs, truncated } = result;
  const numericStats: QueryNumericStat[] = [];

  for (const col of columns) {
    const nums: number[] = [];
    let hasNonNumericString = false;
    for (const r of rows) {
      const v = r[col];
      if (v === null || v === undefined || v === '') continue;
      if (typeof v === 'number' && Number.isFinite(v)) {
        nums.push(v);
      } else if (typeof v === 'string' && /^-?\d+(?:\.\d+)?$/.test(v.trim())) {
        nums.push(Number(v.trim()));
      } else {
        hasNonNumericString = true;
        break;
      }
    }
    if (!hasNonNumericString && nums.length > 0 && !/^(id|year|month)$/i.test(col)) {
      const sum = round2(nums.reduce((s, n) => s + n, 0));
      const min = round2(Math.min(...nums));
      const max = round2(Math.max(...nums));
      const avg = round2(sum / nums.length);
      numericStats.push({
        column: col,
        label: prettifyColName(col),
        sum,
        avg,
        min,
        max,
        count: nums.length,
        isCurrency: isCurrencyColumn(col) && !isPercentColumn(col),
        isPercent: isPercentColumn(col),
      });
    }
  }

  // Status / category breakdown (prefer status, then type, then category)
  const catCol =
    columns.find((c) => /^(status)$/i.test(c)) ||
    columns.find((c) => /^(type|category|action)$/i.test(c)) ||
    null;
  let statusBreakdown: SqliteQueryOutcomeSummary['statusBreakdown'] = null;
  if (catCol && rows.length > 0) {
    const counts = new Map<string, number>();
    for (const r of rows) {
      const raw = r[catCol];
      const key = raw === null || raw === undefined || String(raw).trim() === '' ? 'Unspecified' : String(raw).trim();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    if (counts.size > 0 && counts.size <= 12) {
      const segments = Array.from(counts.entries())
        .map(([value, count]) => ({
          value,
          count,
          pct: round2((count / rows.length) * 100),
        }))
        .sort((a, b) => b.count - a.count);
      statusBreakdown = { column: prettifyColName(catCol), segments };
    }
  }

  // Pick primary label & metric column for visual bar summary
  const preferredLabels = ['bill_name', 'name', 'bill', 'type', 'category', 'month', 'yr', 'year', 'table_name', 'status'];
  const primaryLabelCol =
    preferredLabels.find((p) => columns.includes(p)) ||
    columns.find((c) => !numericStats.some((ns) => ns.column === c)) ||
    columns[0] ||
    null;

  const preferredMetrics = [
    'current_balance',
    'total_balance',
    'amount',
    'total_due',
    'total_paid',
    'paid_amount',
    'apr',
    'bill_count',
    'row_count',
  ];
  const primaryStat =
    preferredMetrics.map((m) => numericStats.find((ns) => ns.column === m)).find(Boolean) ||
    numericStats.find((ns) => ns.isCurrency && ns.sum > 0) ||
    numericStats[0] ||
    null;

  const visualBars: QueryVisualBar[] = [];
  if (primaryLabelCol && primaryStat && rows.length > 0) {
    const paired = rows
      .map((r) => {
        const lbl = r[primaryLabelCol];
        const rawVal = r[primaryStat.column];
        const num = typeof rawVal === 'number' ? rawVal : Number(rawVal);
        return {
          label: lbl === null || lbl === undefined || String(lbl).trim() === '' ? '—' : String(lbl),
          value: Number.isFinite(num) ? round2(num) : 0,
        };
      })
      .filter((item) => item.value > 0)
      .sort((a, b) => b.value - a.value)
      .slice(0, 8);

    const maxVal = paired.length > 0 ? Math.max(...paired.map((p) => p.value)) : 1;
    const totalPos = paired.reduce((s, p) => s + p.value, 0) || 1;
    for (const item of paired) {
      const formattedValue = primaryStat.isCurrency
        ? formatUSD(item.value)
        : primaryStat.isPercent
          ? formatPercent(item.value)
          : item.value.toLocaleString();
      visualBars.push({
        label: item.label,
        value: item.value,
        formattedValue,
        pctOfMax: Math.max(6, Math.round((item.value / maxVal) * 100)),
        pctOfTotal: round2((item.value / totalPos) * 100),
      });
    }
  }

  // Concise executive narrative
  const parts: string[] = [
    `Returned ${rowCount} ${rowCount === 1 ? 'row' : 'rows'} across ${columns.length} ${columns.length === 1 ? 'column' : 'columns'} in ${elapsedMs} ms`,
  ];
  if (primaryStat) {
    if (primaryStat.isCurrency) {
      parts.push(`Total ${primaryStat.label}: ${formatUSD(primaryStat.sum)} (avg ${formatUSD(primaryStat.avg)})`);
    } else if (primaryStat.isPercent) {
      parts.push(`Avg ${primaryStat.label}: ${formatPercent(primaryStat.avg)} (peak ${formatPercent(primaryStat.max)})`);
    } else {
      parts.push(`${primaryStat.label} sum: ${primaryStat.sum.toLocaleString()}`);
    }
  }
  if (statusBreakdown) {
    const topSegs = statusBreakdown.segments
      .slice(0, 4)
      .map((s) => `${s.value}: ${s.count}`)
      .join(', ');
    parts.push(`${statusBreakdown.column}: ${topSegs}`);
  }
  if (truncated) {
    parts.push(`capped at ${result.maxRows} rows`);
  }

  return {
    rowCount,
    columnCount: columns.length,
    elapsedMs,
    truncated,
    narrative: `${parts.join(' · ')}.`,
    numericStats,
    primaryLabelCol,
    primaryMetricCol: primaryStat?.column || null,
    visualBars,
    statusBreakdown,
  };
}
