import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  Download,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Table2,
} from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import {
  fetchSqliteTables,
  runSqliteQuery,
  type SqliteQueryResult,
  type SqliteTableInfo,
} from '../../services/api.ts';
import { formatPercent, formatUSD } from '../../utils/money.ts';
import { summarizeSqliteQueryOutcome } from '../../utils/querySummary.ts';
import { Modal } from './Modal.tsx';

interface SampleQuery {
  id: string;
  title: string;
  description: string;
  sql: string;
}

function buildAdminBillSamples(month: string): SampleQuery[] {
  const safeMonth = /^\d{4}-\d{2}$/.test(month) ? month : '2026-12';
  return [
    {
      id: 'month-bills',
      title: `${safeMonth} Bills Breakdown`,
      description: 'Visible Admin Monthly Bills for the active month ordered by due date.',
      sql: `SELECT
  json_extract(b.value, '$.name') AS bill_name,
  json_extract(b.value, '$.type') AS type,
  json_extract(b.value, '$.amount') AS amount,
  json_extract(b.value, '$.due') AS due_date,
  json_extract(b.value, '$.status') AS status,
  json_extract(b.value, '$.paidDate') AS paid_date,
  json_extract(b.value, '$.apr') AS apr,
  json_extract(b.value, '$.currentBalance') AS current_balance
FROM admin_months m,
     json_each(m.bills_json) b
WHERE m.month = '${safeMonth}'
  AND COALESCE(json_extract(b.value, '$.hidden'), 0) = 0
ORDER BY due_date, bill_name;`,
    },
    {
      id: 'unpaid-bills',
      title: `${safeMonth} Unpaid Bills`,
      description: 'Active bills not yet marked Paid or Paid Off for the selected month.',
      sql: `SELECT
  json_extract(b.value, '$.name') AS bill_name,
  json_extract(b.value, '$.type') AS type,
  json_extract(b.value, '$.amount') AS amount,
  json_extract(b.value, '$.due') AS due_date,
  json_extract(b.value, '$.status') AS status,
  json_extract(b.value, '$.currentBalance') AS current_balance
FROM admin_months m,
     json_each(m.bills_json) b
WHERE m.month = '${safeMonth}'
  AND COALESCE(json_extract(b.value, '$.hidden'), 0) = 0
  AND COALESCE(json_extract(b.value, '$.status'), 'Unpaid') NOT IN ('Paid', 'Paid Off')
ORDER BY due_date, amount DESC;`,
    },
    {
      id: 'monthly-summary',
      title: 'Recent 12 Months Summary',
      description: 'Budget fund, cash used, bill counts, and active vs. paid totals per month.',
      sql: `SELECT
  m.month,
  m.monthly_budget_fund AS budget_fund,
  m.monthly_cash_used AS cash_used,
  COUNT(b.key) AS total_bills,
  SUM(CASE WHEN json_extract(b.value, '$.status') = 'Paid' THEN 1 ELSE 0 END) AS paid_count,
  ROUND(SUM(CASE WHEN COALESCE(json_extract(b.value, '$.hidden'), 0) = 0
                  AND COALESCE(json_extract(b.value, '$.status'), '') != 'Paid Off'
                 THEN COALESCE(CAST(json_extract(b.value, '$.amount') AS REAL), 0) ELSE 0 END), 2) AS active_bills_total,
  ROUND(SUM(CASE WHEN COALESCE(json_extract(b.value, '$.hidden'), 0) = 0
                  AND json_extract(b.value, '$.status') = 'Paid'
                 THEN COALESCE(CAST(json_extract(b.value, '$.amount') AS REAL), 0) ELSE 0 END), 2) AS paid_total
FROM admin_months m
LEFT JOIN json_each(m.bills_json) b
GROUP BY m.month
ORDER BY m.month DESC
LIMIT 12;`,
    },
    {
      id: 'debt-by-type',
      title: `${safeMonth} Debt & Utilization by Type`,
      description: 'Total balances, credit limits, and monthly payments grouped by bill type.',
      sql: `SELECT
  json_extract(b.value, '$.type') AS bill_type,
  COUNT(*) AS accounts,
  ROUND(SUM(COALESCE(CAST(json_extract(b.value, '$.currentBalance') AS REAL), 0)), 2) AS total_balance,
  ROUND(SUM(COALESCE(CAST(json_extract(b.value, '$.creditLimit') AS REAL), 0)), 2) AS total_limit,
  ROUND(SUM(COALESCE(CAST(json_extract(b.value, '$.amount') AS REAL), 0)), 2) AS monthly_payment
FROM admin_months m,
     json_each(m.bills_json) b
WHERE m.month = '${safeMonth}'
  AND COALESCE(json_extract(b.value, '$.status'), '') != 'Paid Off'
  AND COALESCE(CAST(json_extract(b.value, '$.currentBalance') AS REAL), 0) > 0
GROUP BY bill_type
ORDER BY total_balance DESC;`,
    },
    {
      id: 'high-apr',
      title: `${safeMonth} APR & Revolving Balances`,
      description: 'Active bills carrying an APR > 0%, ordered by highest APR first.',
      sql: `SELECT
  json_extract(b.value, '$.name') AS bill_name,
  json_extract(b.value, '$.type') AS type,
  CAST(json_extract(b.value, '$.apr') AS REAL) AS apr_pct,
  json_extract(b.value, '$.amount') AS monthly_payment,
  json_extract(b.value, '$.currentBalance') AS current_balance,
  json_extract(b.value, '$.creditLimit') AS credit_limit,
  json_extract(b.value, '$.status') AS status
FROM admin_months m,
     json_each(m.bills_json) b
WHERE m.month = '${safeMonth}'
  AND COALESCE(json_extract(b.value, '$.status'), '') != 'Paid Off'
  AND CAST(NULLIF(json_extract(b.value, '$.apr'), '') AS REAL) > 0
ORDER BY apr_pct DESC, current_balance DESC;`,
    },
    {
      id: 'yearly-totals',
      title: 'Yearly Admin Bills Totals',
      description: 'Aggregated monthly bill totals and paid amounts by calendar year.',
      sql: `SELECT
  SUBSTR(m.month, 1, 4) AS year,
  COUNT(DISTINCT m.month) AS months_count,
  ROUND(SUM(CASE WHEN COALESCE(json_extract(b.value, '$.hidden'), 0) = 0
                  AND COALESCE(json_extract(b.value, '$.status'), '') != 'Paid Off'
                 THEN COALESCE(CAST(json_extract(b.value, '$.amount') AS REAL), 0) ELSE 0 END), 2) AS total_active_bills,
  ROUND(SUM(CASE WHEN COALESCE(json_extract(b.value, '$.hidden'), 0) = 0
                  AND json_extract(b.value, '$.status') = 'Paid'
                 THEN COALESCE(CAST(json_extract(b.value, '$.amount') AS REAL), 0) ELSE 0 END), 2) AS total_paid
FROM admin_months m
LEFT JOIN json_each(m.bills_json) b
GROUP BY year
ORDER BY year DESC;`,
    },
    {
      id: 'track-bill',
      title: 'Track Bill History (Chase)',
      description: 'Month-by-month payments and balances matching a bill name filter.',
      sql: `SELECT
  m.month,
  json_extract(b.value, '$.name') AS bill_name,
  json_extract(b.value, '$.amount') AS amount,
  json_extract(b.value, '$.status') AS status,
  json_extract(b.value, '$.paidDate') AS paid_date,
  json_extract(b.value, '$.currentBalance') AS current_balance
FROM admin_months m,
     json_each(m.bills_json) b
WHERE json_extract(b.value, '$.name') LIKE '%Chase%'
ORDER BY m.month DESC, bill_name
LIMIT 50;`,
    },
    {
      id: 'bill-audit-log',
      title: 'Recent Bill Audit Log',
      description: 'Latest recorded Admin bill mutations stored in admin_archives.',
      sql: `SELECT
  month,
  json_extract(payload_json, '$.billName') AS bill_name,
  json_extract(payload_json, '$.field') AS field,
  json_extract(payload_json, '$.before') AS before_val,
  json_extract(payload_json, '$.after') AS after_val,
  json_extract(payload_json, '$.changedAt') AS changed_at,
  json_extract(payload_json, '$.changedByName') AS changed_by
FROM admin_archives
WHERE kind = 'billAuditLog'
ORDER BY created_at DESC
LIMIT 30;`,
    },
  ];
}

function escapeCsvCell(val: unknown): string {
  if (val === null || val === undefined) return '';
  const str = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function formatCellPreview(val: unknown): { text: string; isNull: boolean; fullTitle?: string } {
  if (val === null || val === undefined) {
    return { text: 'NULL', isNull: true };
  }
  const raw = typeof val === 'object' ? JSON.stringify(val) : String(val);
  if (raw.length > 140) {
    return { text: `${raw.slice(0, 140)}…`, isNull: false, fullTitle: raw };
  }
  return { text: raw, isNull: false };
}

export const SqliteExplorerPanel: React.FC = () => {
  const { selectedMonth, pushToast } = useApp();
  const samples = useMemo(() => buildAdminBillSamples(selectedMonth), [selectedMonth]);

  const [tables, setTables] = useState<SqliteTableInfo[]>([]);
  const [tablesLoading, setTablesLoading] = useState(true);
  const [tablesError, setTablesError] = useState<string | null>(null);
  const [expandedTable, setExpandedTable] = useState<string | null>('admin_months');

  const [sql, setSql] = useState<string>(() => samples[0].sql);
  const [activeSampleId, setActiveSampleId] = useState<string>(samples[0].id);
  const [maxRows, setMaxRows] = useState<number>(250);
  const [running, setRunning] = useState(false);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [result, setResult] = useState<SqliteQueryResult | null>(null);
  const [lastQueryTitle, setLastQueryTitle] = useState<string>('SQLite Query Outcome');
  const [lastExecutedSql, setLastExecutedSql] = useState<string>('');
  const [outcomeModalOpen, setOutcomeModalOpen] = useState(false);
  const [modalSearch, setModalSearch] = useState('');
  const [showSqlInModal, setShowSqlInModal] = useState(false);

  const outcomeSummary = useMemo(
    () => (result ? summarizeSqliteQueryOutcome(result) : null),
    [result]
  );

  const filteredModalRows = useMemo(() => {
    if (!result) return [];
    const q = modalSearch.trim().toLowerCase();
    if (!q) return result.rows;
    return result.rows.filter((row) =>
      result.columns.some((c) => {
        const val = row[c];
        return val !== null && val !== undefined && String(val).toLowerCase().includes(q);
      })
    );
  }, [result, modalSearch]);

  const loadTables = async () => {
    setTablesLoading(true);
    setTablesError(null);
    try {
      const res = await fetchSqliteTables();
      setTables(res.tables || []);
    } catch (err) {
      setTablesError(err instanceof Error ? err.message : 'Unable to reach local SQLite server.');
    } finally {
      setTablesLoading(false);
    }
  };

  useEffect(() => {
    loadTables();
  }, []);

  const executeSql = async (queryText: string, explicitTitle?: string) => {
    setRunning(true);
    setQueryError(null);
    const activeTitle =
      explicitTitle ||
      samples.find((s) => s.id === activeSampleId && s.sql.trim() === queryText.trim())?.title ||
      'Custom SQLite Query Outcome';
    try {
      const res = await runSqliteQuery(queryText, maxRows);
      setResult(res);
      setLastQueryTitle(activeTitle);
      setLastExecutedSql(queryText);
      setModalSearch('');
      setShowSqlInModal(false);
      setOutcomeModalOpen(true);
    } catch (err) {
      setQueryError(err instanceof Error ? err.message : 'Query execution failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleSelectSample = (sample: SampleQuery) => {
    setActiveSampleId(sample.id);
    setSql(sample.sql);
    if (!tablesError) {
      void executeSql(sample.sql, sample.title);
    }
  };

  const handlePreviewTable = (tableName: string) => {
    const safeIdent = `"${tableName.replace(/"/g, '""')}"`;
    const previewSql =
      tableName === 'admin_months'
        ? `SELECT month, monthly_budget_fund, monthly_cash_used, copied_forward_from, historical_import, updated_at, updated_by\nFROM admin_months\nORDER BY month DESC\nLIMIT 25;`
        : `SELECT * FROM ${safeIdent} LIMIT 25;`;
    setActiveSampleId('');
    setSql(previewSql);
    if (!tablesError) {
      void executeSql(previewSql, `Table Preview: ${tableName}`);
    }
  };

  const handleExportCsv = () => {
    if (!result || result.columns.length === 0) return;
    const lines = [
      result.columns.map(escapeCsvCell).join(','),
      ...result.rows.map((r) => result.columns.map((c) => escapeCsvCell(r[c])).join(',')),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sqlite-query-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ tone: 'success', title: 'Exported query CSV', detail: `${result.rowCount} rows downloaded.` });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#e3dfd4] bg-[#efece4] px-3.5 py-2.5 text-xs dark:border-slate-700 dark:bg-slate-800/60">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[#1f7a4c]" />
          <span>
            <strong>Read-Only SQLite Explorer</strong> · Query local <code>data/budget-app.db</code> safely (
            <code>SELECT</code>, <code>WITH</code>, <code>PRAGMA</code>, <code>EXPLAIN</code>)
          </span>
        </div>
        <button
          type="button"
          onClick={loadTables}
          disabled={tablesLoading}
          className="inline-flex items-center gap-1 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1 font-semibold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
        >
          <RefreshCw className={`h-3 w-3 ${tablesLoading ? 'animate-spin' : ''}`} />
          Refresh Tables
        </button>
      </div>

      {tablesError && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>Local SQLite server not connected:</strong> {tablesError} You can still browse the Admin Monthly Bills
            sample SQL queries below, and run live queries when connected to the local server (
            <code>http://localhost:3001</code>).
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Left Sidebar: SQLite Tables */}
        <div className="space-y-2 lg:col-span-4">
          <div className="flex items-center justify-between">
            <h3 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#5c5953] dark:text-slate-400">
              <Database className="h-3.5 w-3.5 text-[#1f7a4c]" />
              SQLite Tables ({tables.length})
            </h3>
          </div>

          <div className="max-h-[420px] space-y-1.5 overflow-y-auto rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-2 dark:border-slate-800 dark:bg-slate-950/40">
            {tablesLoading ? (
              <div className="p-4 text-center text-xs text-[#6b675e]">Loading tables...</div>
            ) : tables.length === 0 ? (
              <div className="p-4 text-center text-xs text-[#6b675e]">
                {tablesError ? 'Connect to local server to list live SQLite tables.' : 'No tables found.'}
              </div>
            ) : (
              tables.map((t) => {
                const isOpen = expandedTable === t.name;
                return (
                  <div
                    key={t.name}
                    className="rounded-lg border border-[#e3dfd4] bg-[#f6f4ef] dark:border-slate-800 dark:bg-slate-900/70"
                  >
                    <div className="flex items-center justify-between gap-1 px-2.5 py-2">
                      <button
                        type="button"
                        onClick={() => setExpandedTable(isOpen ? null : t.name)}
                        className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-semibold"
                      >
                        {isOpen ? (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[#6b675e]" />
                        ) : (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#6b675e]" />
                        )}
                        <Table2 className="h-3.5 w-3.5 shrink-0 text-[#1f7a4c]" />
                        <span className="truncate font-mono">{t.name}</span>
                      </button>
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-[#e3dfd4] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#4a463f] dark:bg-slate-800 dark:text-slate-300">
                          {t.rowCount.toLocaleString()}
                        </span>
                        <button
                          type="button"
                          onClick={() => handlePreviewTable(t.name)}
                          className="rounded border border-[#dcd8ce] bg-[#faf8f4] px-1.5 py-0.5 text-[10px] font-semibold text-[#1f7a4c] hover:bg-[#ecfdf5] dark:border-slate-700 dark:bg-slate-800 dark:text-emerald-400"
                          title={`Preview rows from ${t.name}`}
                        >
                          Preview
                        </button>
                      </div>
                    </div>

                    {isOpen && (
                      <div className="border-t border-[#e3dfd4] bg-[#faf8f4] px-2.5 py-2 dark:border-slate-800 dark:bg-slate-950/50">
                        <div className="space-y-1">
                          {t.columns.map((c) => (
                            <div key={c.name} className="flex items-center justify-between gap-2 text-[11px]">
                              <span className="truncate font-mono text-[#1a1917] dark:text-slate-200">
                                {c.name}
                                {c.primaryKey && (
                                  <span className="ml-1 rounded bg-emerald-100 px-1 text-[9px] font-bold text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                                    PK
                                  </span>
                                )}
                              </span>
                              <span className="shrink-0 font-mono text-[10px] text-[#6b675e] dark:text-slate-400">
                                {c.type}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Area: Sample Queries + Editor + Results */}
        <div className="space-y-3 lg:col-span-8">
          <div>
            <h3 className="mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#5c5953] dark:text-slate-400">
              <Sparkles className="h-3.5 w-3.5 text-[#1f7a4c]" />
              Sample Queries — Admin Monthly Bills
            </h3>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {samples.map((s) => {
                const selected = activeSampleId === s.id;
                return (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => handleSelectSample(s)}
                    className={`rounded-xl border p-2.5 text-left transition ${
                      selected
                        ? 'border-[#1f7a4c] bg-[#ecfdf5]/80 dark:border-emerald-700 dark:bg-emerald-950/30'
                        : 'border-[#e3dfd4] bg-[#faf8f4] hover:bg-[#efece4] dark:border-slate-800 dark:bg-slate-900/60 dark:hover:bg-slate-800'
                    }`}
                  >
                    <div className="text-xs font-bold text-[#1a1917] dark:text-slate-100">{s.title}</div>
                    <div className="mt-0.5 text-[11px] text-[#6b675e] dark:text-slate-400">{s.description}</div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-3 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="sqlite-sql-input" className="text-xs font-bold text-[#4a463f] dark:text-slate-300">
                SQL Editor <span className="font-normal text-[#6b675e]">(Ctrl/Cmd + Enter to run)</span>
              </label>
              <div className="flex items-center gap-2 text-xs">
                <label className="flex items-center gap-1 text-[#6b675e]">
                  Row limit:
                  <select
                    value={maxRows}
                    onChange={(e) => setMaxRows(Number(e.target.value))}
                    className="rounded-md border border-[#dcd8ce] bg-[#f6f4ef] px-1.5 py-0.5 text-xs dark:border-slate-700 dark:bg-slate-800"
                  >
                    <option value={50}>50</option>
                    <option value={250}>250</option>
                    <option value={500}>500</option>
                    <option value={1000}>1000</option>
                  </select>
                </label>
              </div>
            </div>

            <textarea
              id="sqlite-sql-input"
              value={sql}
              onChange={(e) => setSql(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void executeSql(sql);
                }
              }}
              rows={7}
              spellCheck={false}
              className="w-full rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] p-2.5 font-mono text-xs leading-relaxed text-[#1a1917] outline-none focus:border-[#1f7a4c] dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              placeholder="SELECT * FROM admin_months ORDER BY month DESC LIMIT 12;"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={running || !sql.trim()}
                  onClick={() => executeSql(sql)}
                  className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#1f7a4c] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#17613b] disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  {running ? 'Running...' : 'Run Query'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSql('');
                    setActiveSampleId('');
                    setQueryError(null);
                  }}
                  className="touch-target rounded-xl border border-[#dcd8ce] px-3 py-1.5 text-xs font-medium hover:bg-[#efece4] dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  Clear
                </button>
              </div>

              {result && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setOutcomeModalOpen(true)}
                    className="touch-target inline-flex items-center gap-1.5 rounded-xl border border-cyan-500/50 bg-cyan-500/12 px-3 py-1.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-500/20 dark:text-cyan-300"
                  >
                    <BarChart3 className="h-3.5 w-3.5" />
                    Summary Dialog
                  </button>
                  {result.columns.length > 0 && (
                    <button
                      type="button"
                      onClick={handleExportCsv}
                      className="touch-target inline-flex items-center gap-1.5 rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-1.5 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 dark:hover:bg-slate-700"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Export CSV
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {queryError && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
              <strong>Query Error:</strong> {queryError}
            </div>
          )}

          {result && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#5c5953] dark:text-slate-400">
                <span>
                  Returned <strong>{result.rowCount}</strong> {result.rowCount === 1 ? 'row' : 'rows'} in{' '}
                  <strong>{result.elapsedMs} ms</strong>
                  {result.truncated && (
                    <span className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                      Truncated at {result.maxRows} rows
                    </span>
                  )}
                </span>
              </div>

              <div className="max-h-[340px] overflow-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                <table className="spreadsheet-table w-full text-left text-xs">
                  <thead className="sticky top-0 bg-[#edeae2] text-[#4a463f] dark:bg-slate-800 dark:text-slate-300">
                    <tr>
                      {result.columns.map((col) => (
                        <th key={col} className="whitespace-nowrap p-2 font-mono font-semibold">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800">
                    {result.rows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-[#efece4] dark:hover:bg-slate-800/40">
                        {result.columns.map((col) => {
                          const cell = formatCellPreview(row[col]);
                          return (
                            <td
                              key={col}
                              title={cell.fullTitle}
                              className={`max-w-[280px] truncate p-2 font-mono ${
                                cell.isNull ? 'italic text-[#9b968c] dark:text-slate-500' : ''
                              }`}
                            >
                              {cell.text}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {result.rows.length === 0 && (
                      <tr>
                        <td
                          colSpan={Math.max(result.columns.length, 1)}
                          className="p-6 text-center text-[#6b675e]"
                        >
                          Query succeeded with 0 rows.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Vivid Polished Query Outcome Summary Dialog */}
      <Modal
        open={outcomeModalOpen && Boolean(result && outcomeSummary)}
        onClose={() => setOutcomeModalOpen(false)}
        title={lastQueryTitle}
        subtitle={outcomeSummary?.narrative}
        size="xl"
        allowPopout
      >
        {result && outcomeSummary && (
          <div className="space-y-4">
            {/* Executive Status Banner */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/35 bg-gradient-to-r from-slate-900 via-emerald-950/50 to-cyan-950/50 p-3.5 text-white shadow-sm">
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-sm font-bold">
                    <span>Query Succeeded</span>
                    <span className="rounded-full bg-emerald-500/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300 ring-1 ring-emerald-400/40">
                      {outcomeSummary.rowCount} {outcomeSummary.rowCount === 1 ? 'row' : 'rows'}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-cyan-500/20 px-2 py-0.5 text-[11px] font-semibold text-cyan-300">
                      <Clock className="h-3 w-3" />
                      {outcomeSummary.elapsedMs} ms
                    </span>
                    {outcomeSummary.truncated && (
                      <span className="rounded-full bg-amber-500/25 px-2 py-0.5 text-[11px] font-bold text-amber-200 ring-1 ring-amber-400/40">
                        Capped at {result.maxRows} rows
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-slate-200/95">{outcomeSummary.narrative}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowSqlInModal((v) => !v)}
                  className="rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                >
                  {showSqlInModal ? 'Hide SQL' : 'View SQL'}
                </button>
                {result.columns.length > 0 && (
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Export CSV
                  </button>
                )}
              </div>
            </div>

            {showSqlInModal && (
              <pre className="max-h-40 overflow-auto rounded-xl border border-slate-800 bg-slate-950 p-3 font-mono text-[11px] leading-relaxed text-cyan-200">
                {lastExecutedSql}
              </pre>
            )}

            {/* Dynamic Numeric Metric Summary Cards */}
            {outcomeSummary.numericStats.length > 0 && (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                {outcomeSummary.numericStats.slice(0, 4).map((st, idx) => {
                  const accents = [
                    'border-cyan-500/35 from-slate-900 to-cyan-950/60 text-cyan-300',
                    'border-emerald-500/35 from-slate-900 to-emerald-950/55 text-emerald-300',
                    'border-amber-500/35 from-slate-900 to-amber-950/50 text-amber-300',
                    'border-violet-500/35 from-slate-900 to-violet-950/50 text-violet-300',
                  ];
                  const accent = accents[idx % accents.length];
                  const fmt = (val: number) =>
                    st.isCurrency ? formatUSD(val) : st.isPercent ? formatPercent(val) : val.toLocaleString();
                  return (
                    <div
                      key={st.column}
                      className={`rounded-xl border bg-gradient-to-br p-3 text-white shadow-sm ${accent}`}
                    >
                      <div className="truncate text-[11px] font-semibold uppercase tracking-wide">{st.label}</div>
                      <div className="mt-1 text-xl font-extrabold tabular-nums text-white">
                        {st.isPercent ? `${fmt(st.avg)} avg` : fmt(st.sum)}
                      </div>
                      <div className="mt-0.5 text-[10.5px] text-slate-300 tabular-nums">
                        {st.isPercent
                          ? `Range ${fmt(st.min)} – ${fmt(st.max)}`
                          : `Avg ${fmt(st.avg)} · Range ${fmt(st.min)} – ${fmt(st.max)}`}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Visual Distribution Charts */}
            {(outcomeSummary.visualBars.length > 0 || outcomeSummary.statusBreakdown) && (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
                {outcomeSummary.visualBars.length > 0 && (
                  <div
                    className={`rounded-2xl border border-[#dcd8ce] bg-slate-950 p-4 text-slate-100 shadow-md dark:border-slate-800 ${
                      outcomeSummary.statusBreakdown ? 'lg:col-span-8' : 'lg:col-span-12'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wide text-cyan-300">
                        Top {outcomeSummary.visualBars.length} by{' '}
                        {outcomeSummary.numericStats.find((n) => n.column === outcomeSummary.primaryMetricCol)?.label ||
                          outcomeSummary.primaryMetricCol}
                      </h4>
                      <span className="text-[10.5px] text-slate-400">
                        Ranked breakdown across returned rows
                      </span>
                    </div>
                    <div className="mt-3 space-y-2">
                      {outcomeSummary.visualBars.map((bar, i) => (
                        <div key={`${bar.label}-${i}`} className="grid grid-cols-[125px_1fr_92px] items-center gap-2 text-xs">
                          <span className="truncate font-semibold text-slate-200" title={bar.label}>
                            {bar.label}
                          </span>
                          <div className="h-4 overflow-hidden rounded-full bg-slate-800/90">
                            <div
                              style={{ width: `${bar.pctOfMax}%` }}
                              className={`h-full rounded-full bg-gradient-to-r ${
                                i === 0
                                  ? 'from-amber-400 to-orange-500'
                                  : i % 2 === 1
                                    ? 'from-cyan-500 to-teal-400'
                                    : 'from-sky-500 to-indigo-400'
                              }`}
                            />
                          </div>
                          <span className="text-right font-bold tabular-nums text-white">
                            {bar.formattedValue}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {outcomeSummary.statusBreakdown && (
                  <div
                    className={`rounded-2xl border border-[#dcd8ce] bg-slate-950 p-4 text-slate-100 shadow-md dark:border-slate-800 ${
                      outcomeSummary.visualBars.length > 0 ? 'lg:col-span-4' : 'lg:col-span-12'
                    }`}
                  >
                    <h4 className="text-xs font-bold uppercase tracking-wide text-emerald-300">
                      {outcomeSummary.statusBreakdown.column} Breakdown
                    </h4>
                    <div className="mt-3 flex h-3 w-full overflow-hidden rounded-full bg-slate-800">
                      {outcomeSummary.statusBreakdown.segments.map((seg, i) => {
                        const segColors = ['bg-emerald-500', 'bg-amber-400', 'bg-cyan-500', 'bg-rose-500', 'bg-violet-500'];
                        return (
                          <div
                            key={seg.value}
                            style={{ width: `${Math.max(4, seg.pct)}%` }}
                            className={segColors[i % segColors.length]}
                            title={`${seg.value}: ${seg.count} (${seg.pct}%)`}
                          />
                        );
                      })}
                    </div>
                    <div className="mt-3 space-y-1.5">
                      {outcomeSummary.statusBreakdown.segments.map((seg, i) => {
                        const pillTones = [
                          'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
                          'border-amber-500/40 bg-amber-500/15 text-amber-300',
                          'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
                          'border-rose-500/40 bg-rose-500/15 text-rose-300',
                        ];
                        return (
                          <div key={seg.value} className="flex items-center justify-between text-xs tabular-nums">
                            <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-bold ${pillTones[i % pillTones.length]}`}>
                              {seg.value}
                            </span>
                            <span className="font-semibold text-slate-200">
                              {seg.count} ({seg.pct}%)
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Searchable Formatted Results Table */}
            <div className="space-y-2 rounded-2xl border border-[#e3dfd4] bg-[#faf8f4] p-3 dark:border-slate-800 dark:bg-slate-900/70">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#1a1917] dark:text-slate-100">
                  Returned Records ({filteredModalRows.length}
                  {modalSearch.trim() ? ` of ${result.rows.length}` : ''})
                </span>
                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6b675e]" />
                  <input
                    value={modalSearch}
                    onChange={(e) => setModalSearch(e.target.value)}
                    placeholder="Filter returned rows..."
                    className="w-full rounded-xl border border-[#dcd8ce] bg-[#f6f4ef] py-1 pl-8 pr-2.5 text-xs outline-none focus:border-[#1f7a4c] dark:border-slate-700 dark:bg-slate-950"
                  />
                </div>
              </div>

              <div className="max-h-[340px] overflow-auto rounded-xl border border-[#e3dfd4] dark:border-slate-800">
                <table className="spreadsheet-table w-full text-left text-xs tabular-nums">
                  <thead className="sticky top-0 bg-[#edeae2] text-[#4a463f] dark:bg-slate-800 dark:text-slate-300">
                    <tr>
                      {result.columns.map((col) => (
                        <th key={col} className="whitespace-nowrap p-2 font-semibold">
                          {col}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#e3dfd4] dark:divide-slate-800">
                    {filteredModalRows.map((row, idx) => (
                      <tr key={idx} className="hover:bg-[#efece4] dark:hover:bg-slate-800/40">
                        {result.columns.map((col) => {
                          const raw = row[col];
                          const stat = outcomeSummary.numericStats.find((n) => n.column === col);
                          const cell = formatCellPreview(raw);
                          const num = typeof raw === 'number' ? raw : Number(raw);
                          const formatted =
                            !cell.isNull && stat && Number.isFinite(num)
                              ? stat.isCurrency
                                ? formatUSD(num)
                                : stat.isPercent
                                  ? formatPercent(num)
                                  : num.toLocaleString()
                              : cell.text;
                          const isStatusCol = col.toLowerCase() === 'status' && !cell.isNull;
                          return (
                            <td
                              key={col}
                              title={cell.fullTitle}
                              className={`max-w-[280px] truncate p-2 ${
                                stat ? 'text-right font-semibold' : ''
                              } ${cell.isNull ? 'italic text-[#9b968c] dark:text-slate-500' : ''}`}
                            >
                              {isStatusCol ? (
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-bold ${
                                    String(raw) === 'Paid'
                                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                      : String(raw) === 'Paid Off'
                                        ? 'bg-slate-500/20 text-slate-600 dark:text-slate-300'
                                        : 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                                  }`}
                                >
                                  {formatted}
                                </span>
                              ) : (
                                formatted
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                    {filteredModalRows.length === 0 && (
                      <tr>
                        <td
                          colSpan={Math.max(result.columns.length, 1)}
                          className="p-6 text-center text-[#6b675e]"
                        >
                          {result.rows.length === 0 ? 'Query succeeded with 0 rows.' : 'No rows match your filter.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
};
