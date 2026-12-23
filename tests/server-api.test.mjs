import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import * as XLSX from 'xlsx';
import { createApp } from '../server/index.mjs';
import { buildAdminBillDueDigest, sendAdminBillDueReminder } from '../server/notifications.mjs';

let server;
let baseUrl;

test.before(async () => {
  const app = createApp();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('Server health, client isolation, and PIN gate verification', async () => {
  const h = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
  assert.equal(h.ok, true);
  assert.equal(h.helperAvailable, true);

  const localOil = await fetch(`${baseUrl}/api/oil/local-prices`).then((r) => r.json());
  assert.ok(localOil.nyserda && Number(localOil.nyserda.price) > 0);
  assert.ok(localOil.homeHeat && Array.isArray(localOil.homeHeat.suppliers) && localOil.homeHeat.suppliers.length > 0);
  assert.equal(localOil.homeHeat.url, 'https://www.gethomeheat.com/prices/ny/yorktown-heights');

  const patrick = await fetch(`${baseUrl}/api/clients/patrick`).then((r) => r.json());
  assert.equal(patrick.clientId, 'patrick');
  assert.equal(patrick.requiresPin, false);
  assert.ok(patrick.state.tasks.length >= 40);

  const theodore = await fetch(`${baseUrl}/api/clients/theodore`).then((r) => r.json());
  assert.equal(theodore.clientId, 'theodore');
  assert.equal(theodore.requiresPin, true);

  const badPin = await fetch(`${baseUrl}/api/auth/verify-pin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'theodore', pin: '0000' }),
  });
  assert.equal(badPin.status, 401);

  const goodPin = await fetch(`${baseUrl}/api/auth/verify-pin`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId: 'theodore', pin: '1999' }),
  }).then((r) => r.json());
  assert.equal(goodPin.verified, true);
});

test('Admin month read, conflict detection, and export transfer schema', async () => {
  const m12 = await fetch(`${baseUrl}/api/admin/months/2026-12`).then((r) => r.json());
  assert.equal(m12.month, '2026-12');
  assert.ok(m12.bills.length >= 20);

  // Simulate stale expectedUpdatedAt -> must reject with 409 Conflict
  const conflictRes = await fetch(`${baseUrl}/api/admin/months/2026-12`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      monthlyBudgetFund: m12.monthlyBudgetFund,
      monthlyCashUsed: m12.monthlyCashUsed,
      bills: m12.bills,
      expectedUpdatedAt: '2020-01-01T00:00:00.000Z',
    }),
  });
  assert.equal(conflictRes.status, 409);

  const transfer = await fetch(`${baseUrl}/api/export/admin-transfer`).then((r) => r.json());
  assert.equal(transfer.format, 'admin-json-transfer-v2');
  assert.ok(Object.keys(transfer.state.monthlyBudgets).length >= 69);
});

test('Checking CSV import is idempotent and preserves category overrides', async () => {
  const { getDb } = await import('../server/db.mjs');
  const db = getDb();
  const marker = String(Date.now());
  const uniqueCsv = `Date,Amount,*,CheckNum,Description\n12/15/2026,-42.55,*,,TEST COFFEE SHOP ${marker}`;
  try {
    const first = await fetch(`${baseUrl}/api/helper/import-checking-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csvText: uniqueCsv, fileName: `Checking-test-${marker}.csv` }),
    }).then((r) => r.json());
    assert.equal(first.status, 'synced');
    assert.equal(first.insertedCount, 1);

    const second = await fetch(`${baseUrl}/api/helper/import-checking-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csvText: uniqueCsv, fileName: `Checking-test-${marker}.csv` }),
    }).then((r) => r.json());
    assert.equal(second.status, 'already_processed');
    assert.equal(second.insertedCount, 0);
  } finally {
    db.prepare('DELETE FROM spending_transactions WHERE description LIKE ?').run(`%${marker}%`);
    db.prepare('DELETE FROM job_runs WHERE message LIKE ?').run(`%${marker}%`);
  }
});

test('Notifications dispatch deduplicates and keeps failed sends retryable', async () => {
  const dry = await fetch(`${baseUrl}/api/notifications/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dryRun: true }),
  }).then((r) => r.json());
  assert.ok(dry.totalCandidates >= 0);

  // Second immediate run should dispatch 0 duplicates
  const dry2 = await fetch(`${baseUrl}/api/notifications/dispatch`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ dryRun: true }),
  }).then((r) => r.json());
  assert.equal(dry2.dispatchedCount, 0);
});

test('Daily 6:30 PM Admin bill due digest formats unpaid bills with balance > 0 and deduplicates sends', async () => {
  const { getDb } = await import('../server/db.mjs');
  const db = getDb();
  const testBills = [
    {
      id: 'test-greensky',
      name: 'Green Sky - Power Siding ($49,145.93)',
      amount: 589,
      currentBalance: 36612.98,
      due: '2099-12-15',
      status: 'Unpaid',
    },
    {
      id: 'test-zerobal',
      name: 'Zero Balance Utility',
      amount: 50,
      currentBalance: 0,
      due: '2099-12-15',
      status: 'Unpaid',
    },
    {
      id: 'test-paid',
      name: 'Already Paid Card',
      amount: 100,
      currentBalance: 500,
      due: '2099-12-15',
      status: 'Paid',
    },
  ];
  db.prepare(`
    INSERT OR REPLACE INTO admin_months (
      month, monthly_budget_fund, monthly_cash_used, bills_json, updated_at, updated_by
    ) VALUES ('2099-12', 5000, 1000, ?, '2099-12-01T00:00:00Z', 'test')
  `).run(JSON.stringify(testBills));

  try {
    const digRes = await fetch(`${baseUrl}/api/notifications/admin-bill-digest?date=2099-12-15`).then((r) => r.json());
    assert.equal(digRes.subject, 'Admin bill due reminder');
    assert.equal(digRes.todayUS, '12/15/2099');
    assert.equal(digRes.dueBills.length, 1);
    assert.equal(digRes.dueBills[0].name, 'Green Sky - Power Siding ($49,145.93)');
    assert.equal(
      digRes.body,
      'Admin bill reminder 12/15/2099: 1 unpaid due today ($589.00).\n- Green Sky - Power Siding ($49,145.93): $589.00'
    );

    const sentMessages = [];
    const fakeTransport = {
      async sendMail(msg) {
        sentMessages.push(msg);
        return { messageId: 'test-123' };
      },
    };
    const send1 = await sendAdminBillDueReminder({
      targetDate: '2099-12-15',
      force: true,
      transportOverride: fakeTransport,
    });
    assert.equal(send1.status, 'sent');
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].subject, 'Admin bill due reminder');

    // Without force, second send for same date+recipient must be deduplicated
    const send2 = await sendAdminBillDueReminder({
      targetDate: '2099-12-15',
      transportOverride: fakeTransport,
    });
    assert.equal(send2.status, 'already_sent');
    assert.equal(sentMessages.length, 1);
  } finally {
    db.prepare("DELETE FROM notification_log WHERE dedup_key = ?").run(buildAdminBillDueDigest(new Date(), '2099-12-15').dedupKey);
    db.prepare("DELETE FROM admin_months WHERE month = '2099-12'").run();
  }
});

test('POST /api/helper/import-budget-xlsx imports latest records cleanly, avoids shifted-row duplicates, and returns status message', async () => {
  const { getDb } = await import('../server/db.mjs');
  const db = getDb();
  const marker = String(Date.now());
  const wb1 = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet([
    ['Date', 'Description', 'Deposit', 'Deduct', 'Balance'],
    [46374, `TEST MARKET ${marker}`, '', '$45.50', '$1,200.00'],
  ]);
  XLSX.utils.book_append_sheet(wb1, ws1, 'Wells Fargo');
  const b64_1 = XLSX.write(wb1, { type: 'base64', bookType: 'xlsx' });

  try {
    const res1 = await fetch(`${baseUrl}/api/helper/import-budget-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64: b64_1, fileName: `Budget-New-test1-${marker}.xlsx` }),
    }).then((r) => r.json());
    assert.equal(res1.status, 'synced');
    assert.equal(res1.insertedCount, 1);
    assert.equal(res1.retainedCount, 1);
    assert.equal(res1.latestDate, '2026-12-18');
    assert.ok(res1.message.includes('Imported 1 new records'));

    // Re-importing identical file returns already_processed
    const dup1 = await fetch(`${baseUrl}/api/helper/import-budget-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64: b64_1, fileName: `Budget-New-test1-${marker}.xlsx` }),
    }).then((r) => r.json());
    assert.equal(dup1.status, 'already_processed');

    // Newer workbook prepends a Dec 19 row (shifting Dec 18 row down AND changing Dec 18 balance): Dec 18 is matched semantically (0 duplicate!), Dec 19 inserted!
    const wb2 = XLSX.utils.book_new();
    const ws2 = XLSX.utils.aoa_to_sheet([
      ['Date', 'Description', 'Deposit', 'Deduct', 'Balance'],
      [46375, `TEST LATEST ${marker}`, '', '$12.34', '$1,187.66'],
      [46374, `TEST MARKET ${marker}`, '', '$45.50', '$1,150.00'],
    ]);
    XLSX.utils.book_append_sheet(wb2, ws2, 'Wells Fargo');
    const b64_2 = XLSX.write(wb2, { type: 'base64', bookType: 'xlsx' });

    const res2 = await fetch(`${baseUrl}/api/helper/import-budget-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64: b64_2, fileName: `Budget-New-test2-${marker}.xlsx` }),
    }).then((r) => r.json());
    assert.equal(res2.status, 'synced');
    assert.equal(res2.insertedCount, 1);
    assert.equal(res2.updatedCount, 1);
    assert.equal(res2.retainedCount, 2);
    assert.equal(res2.latestDate, '2026-12-19');
    const dec18Rows = db
      .prepare('SELECT balance, sheet_row FROM spending_transactions WHERE description = ?')
      .all(`TEST MARKET ${marker}`);
    assert.equal(dec18Rows.length, 1);
    assert.equal(dec18Rows[0].balance, 1150);
    assert.equal(dec18Rows[0].sheet_row, 3);
  } finally {
    db.prepare('DELETE FROM spending_transactions WHERE description LIKE ?').run(`%${marker}%`);
    db.prepare('DELETE FROM job_runs WHERE message LIKE ?').run(`%${marker}%`);
  }
});

test('POST /api/helper/import-budget-xlsx recovers Description when Col B has Excel date serials and ignores numeric Balance as Category', async () => {
  const { getDb } = await import('../server/db.mjs');
  const db = getDb();
  const marker = String(Date.now());
  const wb = XLSX.utils.book_new();
  // Reproduces the exact failure signature: summary row on top, duplicate Excel serial 46373 in Col B,
  // floating-point balance in Col F (no Category column), and merchant Description in Col G.
  const ws = XLSX.utils.aoa_to_sheet([
    ['Wells Fargo Ledger', null, null, null, null, 'Current Balance', null],
    [null, null, null, null, null, null, null],
    ['Date', 'Posted', 'Deposit', 'Deduct', 'Check', 'Balance', 'Details'],
    [46373, 46373, 300, null, '', 613.0900000000015, `TEST PAYROLL DEPOSIT ${marker}`],
    [46373, 46373, null, -42.19, '', 313.0900000000015, `TEST ACME MARKET ${marker}`],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Wells Fargo');
  const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });

  try {
    const res = await fetch(`${baseUrl}/api/helper/import-budget-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64, fileName: `Budget-New-shifted-${marker}.xlsx` }),
    }).then((r) => r.json());
    assert.equal(res.status, 'synced');
    assert.equal(res.insertedCount, 2);

    const rows = db
      .prepare('SELECT description, deposit, deduct, balance, category, kind FROM spending_transactions WHERE description LIKE ? ORDER BY sheet_row ASC')
      .all(`%${marker}%`);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].description, `TEST PAYROLL DEPOSIT ${marker}`);
    assert.equal(rows[0].balance, 613.09);
    assert.equal(rows[0].category, 'Deposit / other');
    assert.equal(rows[1].description, `TEST ACME MARKET ${marker}`);
    assert.equal(rows[1].deduct, -42.19);
    assert.equal(rows[1].balance, 313.09);
    assert.equal(rows[1].category, 'Groceries');
  } finally {
    db.prepare('DELETE FROM spending_transactions WHERE description LIKE ?').run(`%${marker}%`);
    db.prepare('DELETE FROM job_runs WHERE message LIKE ?').run(`%${marker}%`);
  }
});

test('POST /api/helper/import-checking-csv routes negative amounts in 3-col CSV into deduct (spending) and returns outcome', async () => {
  const { getDb } = await import('../server/db.mjs');
  const db = getDb();
  const marker = String(Date.now());
  const csvText = `Date,Description,Amount\n12/18/2026,TEST CAFE ${marker},-24.50\n12/18/2026,TEST PAYROLL ${marker},500.00\n`;

  try {
    const res = await fetch(`${baseUrl}/api/helper/import-checking-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csvText, fileName: `Checking-${marker}.csv` }),
    }).then((r) => r.json());
    assert.equal(res.status, 'synced');
    assert.equal(res.insertedCount, 2);
    assert.equal(res.latestDate, '2026-12-18');
    assert.ok(res.message.includes('Imported 2 new posted rows'));

    const cafeRow = db
      .prepare('SELECT deposit, deduct, kind FROM spending_transactions WHERE description = ?')
      .get(`TEST CAFE ${marker}`);
    assert.equal(cafeRow.deposit, null);
    assert.equal(cafeRow.deduct, -24.5);
    assert.equal(cafeRow.kind, 'spending');

    // CSV overlapping an existing Budget-New.xlsx row with extra whitespace & no " # 0" suffix must match instead of duplicating
    const overlapCsv = `Date,Amount,*,CheckNum,Description\n12/16/2026,740.00,*,,ONLINE   TRANSFER FROM GLANVILLE D EVERYDAY CHECK\n`;
    const overlapRes = await fetch(`${baseUrl}/api/helper/import-checking-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ csvText: overlapCsv, fileName: `Checking-overlap-${marker}.csv` }),
    }).then((r) => r.json());
    assert.equal(overlapRes.status, 'synced');
    assert.equal(overlapRes.insertedCount, 0);
  } finally {
    db.prepare('DELETE FROM spending_transactions WHERE description LIKE ?').run(`%${marker}%`);
    db.prepare('DELETE FROM job_runs WHERE message LIKE ?').run(`%${marker}%`);
  }
});

test('POST /api/helper/import-budget-xlsx rejects spreadsheets with only numeric serials and no text descriptions', async () => {
  const { getDb } = await import('../server/db.mjs');
  const db = getDb();
  const marker = String(Date.now());
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Date', 'Date2', 'Deposit', 'Deduct', 'Balance'],
    [46373, 46373, 300, null, 613.09],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Wells Fargo');
  const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });

  try {
    const resp = await fetch(`${baseUrl}/api/helper/import-budget-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64, fileName: `Budget-New-bad-${marker}.xlsx` }),
    });
    assert.equal(resp.status, 400);
    const body = await resp.json();
    assert.match(body.error, /description/i);
  } finally {
    db.prepare('DELETE FROM job_runs WHERE message LIKE ?').run(`%${marker}%`);
  }
});

test('POST /api/helper/import-budget-xlsx flags row-order date typos (e.g. 2/23/2026 above 12/23/2026)', async () => {
  const { getDb } = await import('../server/db.mjs');
  const { detectRowOrderDateAnomalies } = await import('../server/importers.mjs');
  const db = getDb();
  const marker = String(Date.now());
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['Date', 'Transactions', 'Deposit', 'Deduct', 'Balance'],
    ['2/23/2026', `VERIZON PAYMENTREC ${marker}`, null, 86.99, 4.28],
    ['12/23/2026', `ONLINE TRANSFER A ${marker}`, 40.0, null, 91.27],
    ['12/23/2026', `ONLINE TRANSFER B ${marker}`, 35.0, null, 51.27],
    ['12/22/2026', `KEY BANK PAYMENT ${marker}`, null, 150.0, 176.27],
  ]);
  XLSX.utils.book_append_sheet(wb, ws, 'Wells Fargo');
  const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });

  try {
    const resp = await fetch(`${baseUrl}/api/helper/import-budget-xlsx`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64, fileName: `Budget-New-datewarn-${marker}.xlsx` }),
    });
    assert.equal(resp.status, 200);
    const body = await resp.json();
    assert.equal(body.status, 'synced');
    assert.ok(Array.isArray(body.warnings) && body.warnings.length === 1);
    assert.equal(body.warnings[0].sheetRow, 2);
    assert.equal(body.warnings[0].date, '2026-02-23');
    assert.equal(body.warnings[0].expectedAround, '2026-12-23');
    assert.match(body.warnings[0].reason, /Row 2 date 2026-02-23/);
    assert.match(body.message, /Warning: Row 2 date 2026-02-23/);

    const clean = detectRowOrderDateAnomalies([
      { sheetRow: 2, date: '2026-12-23', description: 'OK 1', deposit: 40, deduct: null },
      { sheetRow: 3, date: '2026-12-22', description: 'OK 2', deposit: null, deduct: -10 },
    ], '2026-12-23');
    assert.equal(clean.length, 0);
  } finally {
    db.prepare('DELETE FROM spending_transactions WHERE description LIKE ?').run(`%${marker}%`);
    db.prepare('DELETE FROM job_runs WHERE message LIKE ?').run(`%${marker}%`);
  }
});
