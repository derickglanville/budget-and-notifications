import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { createApp } from '../server/index.mjs';
import {
  executeReadOnlySqliteQuery,
  listSqliteTables,
  validateReadOnlySql,
} from '../server/sqliteQuery.mjs';

test('listSqliteTables returns database tables with columns and row counts', () => {
  const { tables } = listSqliteTables();
  const names = tables.map((t) => t.name);
  assert.ok(names.includes('admin_months'));
  assert.ok(names.includes('admin_archives'));
  assert.ok(names.includes('clients'));
  assert.ok(names.includes('spending_transactions'));

  const adminMonths = tables.find((t) => t.name === 'admin_months');
  assert.ok(adminMonths.rowCount >= 69);
  assert.ok(adminMonths.columns.some((c) => c.name === 'bills_json'));
});

test('validateReadOnlySql rejects mutations and multi-statement queries', () => {
  assert.throws(() => validateReadOnlySql('DELETE FROM admin_months'), /Read-only/);
  assert.throws(() => validateReadOnlySql('DROP TABLE clients'), /Read-only/);
  assert.throws(() => validateReadOnlySql('UPDATE clients SET pin_code = ""'), /Read-only/);
  assert.throws(() => validateReadOnlySql('SELECT 1; DROP TABLE clients'), /single SQL statement/);
  assert.throws(() => validateReadOnlySql('PRAGMA journal_mode = DELETE'), /PRAGMA assignments/);
  assert.throws(() => validateReadOnlySql('   -- comment only\n'), /Please enter a SQL query/);

  // Semicolon inside a string literal should be permitted
  const ok = validateReadOnlySql("SELECT 1 AS x WHERE 'a;b' = 'a;b';");
  assert.match(ok, /^SELECT 1 AS x/);
});

test('All Admin Monthly Bills sample queries execute cleanly in read-only mode', () => {
  const queries = [
    `SELECT json_extract(b.value, '$.name') AS bill_name, json_extract(b.value, '$.amount') AS amount
     FROM admin_months m, json_each(m.bills_json) b
     WHERE m.month = '2026-12' AND COALESCE(json_extract(b.value, '$.hidden'), 0) = 0
     ORDER BY json_extract(b.value, '$.due'), bill_name;`,
    `SELECT json_extract(b.value, '$.name') AS bill_name, json_extract(b.value, '$.status') AS status
     FROM admin_months m, json_each(m.bills_json) b
     WHERE m.month = '2026-12'
       AND COALESCE(json_extract(b.value, '$.hidden'), 0) = 0
       AND COALESCE(json_extract(b.value, '$.status'), 'Unpaid') NOT IN ('Paid', 'Paid Off');`,
    `SELECT m.month, m.monthly_budget_fund AS budget_fund, COUNT(b.key) AS total_bills
     FROM admin_months m LEFT JOIN json_each(m.bills_json) b
     GROUP BY m.month ORDER BY m.month DESC LIMIT 12;`,
    `SELECT json_extract(b.value, '$.type') AS bill_type,
            ROUND(SUM(COALESCE(CAST(json_extract(b.value, '$.currentBalance') AS REAL), 0)), 2) AS total_balance
     FROM admin_months m, json_each(m.bills_json) b
     WHERE m.month = '2026-12'
       AND COALESCE(json_extract(b.value, '$.status'), '') != 'Paid Off'
       AND COALESCE(CAST(json_extract(b.value, '$.currentBalance') AS REAL), 0) > 0
     GROUP BY bill_type;`,
    `SELECT json_extract(b.value, '$.name') AS bill_name, CAST(json_extract(b.value, '$.apr') AS REAL) AS apr_pct
     FROM admin_months m, json_each(m.bills_json) b
     WHERE m.month = '2026-12'
       AND COALESCE(json_extract(b.value, '$.status'), '') != 'Paid Off'
       AND CAST(NULLIF(json_extract(b.value, '$.apr'), '') AS REAL) > 0
     ORDER BY apr_pct DESC;`,
    `SELECT SUBSTR(m.month, 1, 4) AS year, COUNT(DISTINCT m.month) AS months_count
     FROM admin_months m LEFT JOIN json_each(m.bills_json) b
     GROUP BY year ORDER BY year DESC;`,
    `SELECT m.month, json_extract(b.value, '$.name') AS bill_name
     FROM admin_months m, json_each(m.bills_json) b
     WHERE json_extract(b.value, '$.name') LIKE '%Chase%'
     ORDER BY m.month DESC LIMIT 50;`,
    `SELECT month, json_extract(payload_json, '$.billName') AS bill_name
     FROM admin_archives WHERE kind = 'billAuditLog' ORDER BY created_at DESC LIMIT 30;`,
  ];

  for (const sql of queries) {
    const res = executeReadOnlySqliteQuery(sql, 250);
    assert.ok(res.columns.length >= 1);
    assert.ok(res.rowCount >= 1);
  }
});

test('Express /api/sqlite/tables and /api/sqlite/query endpoints return JSON', async () => {
  const app = createApp();
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    const tablesRes = await fetch(`${baseUrl}/api/sqlite/tables`);
    assert.equal(tablesRes.status, 200);
    const tablesJson = await tablesRes.json();
    assert.ok(tablesJson.tables.some((t) => t.name === 'admin_months'));

    const queryRes = await fetch(`${baseUrl}/api/sqlite/query`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sql: "SELECT month, monthly_budget_fund FROM admin_months WHERE month = '2026-12'",
      }),
    });
    assert.equal(queryRes.status, 200);
    const queryJson = await queryRes.json();
    assert.equal(queryJson.rowCount, 1);
    assert.equal(queryJson.rows[0].month, '2026-12');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
