import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { getDb } from './db.mjs';
import { seedDatabaseIfEmpty } from './seed.mjs';
import {
  buildAdminBillDueDigest,
  dispatchPendingNotifications,
  evaluateNotificationCandidates,
  loadLocalEnv,
  nyTimeHHMM,
  sendAdminBillDueReminder,
} from './notifications.mjs';
import {
  importCheckingCsvContent,
  importBudgetWorkbookBuffer,
  createServerBackup,
} from './importers.mjs';
import { executeReadOnlySqliteQuery, listSqliteTables } from './sqliteQuery.mjs';

const PORT = Number(process.env.PORT || 3001);
const APP_VERSION = '2.0.0';
const SITE_BUILD_VERSION = '2026.12.16-v2';

export function createApp() {
  const db = getDb();
  const seedResult = seedDatabaseIfEmpty();
  if (seedResult.seeded) {
    console.log('[db] Seeded SQLite database from app-complete-data-2026-12-16.json:', seedResult);
  }

  const app = express();
  app.use(express.json({ limit: '25mb' }));

  // Health & diagnostics
  app.get('/api/health', (_req, res) => {
    const adminRow = db.prepare("SELECT updated_at, archive_version FROM clients WHERE client_id = 'admin'").get();
    res.json({
      ok: true,
      appVersion: APP_VERSION,
      siteBuildVersion: SITE_BUILD_VERSION,
      serverTime: new Date().toISOString(),
      serverSaveTime: adminRow?.updated_at || null,
      archiveManifestVersion: adminRow?.archive_version || '',
      helperAvailable: true,
    });
  });

  // PIN verification (PINs live server-side, never shipped in public JS bundle)
  app.post('/api/auth/verify-pin', (req, res) => {
    const { clientId, pin } = req.body || {};
    if (!clientId) return res.status(400).json({ error: 'Missing clientId' });
    const row = db.prepare('SELECT pin_code FROM clients WHERE client_id = ?').get(clientId);
    if (!row) return res.status(404).json({ error: 'Client not found' });
    if (!row.pin_code || row.pin_code === String(pin || '').trim()) {
      return res.json({ verified: true });
    }
    return res.status(401).json({ verified: false, error: 'Invalid PIN code' });
  });

  // Read client workspace state
  app.get('/api/clients/:clientId', (req, res) => {
    const { clientId } = req.params;
    const row = db.prepare('SELECT * FROM clients WHERE client_id = ?').get(clientId);
    if (!row) return res.status(404).json({ error: `Client "${clientId}" not found.` });
    const state = JSON.parse(row.state_json);
    res.json({
      clientId: row.client_id,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by,
      archiveVersion: row.archive_version,
      requiresPin: Boolean(row.pin_code),
      state,
    });
  });

  // Update client workspace state with conflict protection
  app.put('/api/clients/:clientId', (req, res) => {
    const { clientId } = req.params;
    const { state, expectedUpdatedAt, updatedBy, forceOverwrite } = req.body || {};
    if (!state || typeof state !== 'object') {
      return res.status(400).json({ error: 'Invalid state payload.' });
    }

    const row = db.prepare('SELECT * FROM clients WHERE client_id = ?').get(clientId);
    if (!row) return res.status(404).json({ error: `Client "${clientId}" not found.` });

    if (expectedUpdatedAt && !forceOverwrite && row.updated_at > expectedUpdatedAt) {
      return res.status(409).json({
        error: 'Conflict: server data is newer than your local snapshot.',
        serverUpdatedAt: row.updated_at,
        serverUpdatedBy: row.updated_by,
        serverState: JSON.parse(row.state_json),
      });
    }

    const nowIso = new Date().toISOString();
    const actor = updatedBy || state.currentUser || row.updated_by;
    const cleanState = { ...state };
    if (clientId === 'admin') {
      delete cleanState.monthlyBudgets;
      delete cleanState.billSnapshots;
      delete cleanState.billAuditLog;
      delete cleanState.history;
    }

    db.prepare(`
      UPDATE clients
      SET state_json = ?, updated_at = ?, updated_by = ?
      WHERE client_id = ?
    `).run(JSON.stringify(cleanState), nowIso, actor, clientId);

    res.json({
      ok: true,
      clientId,
      updatedAt: nowIso,
      updatedBy: actor,
    });
  });

  // Admin monthly budgets list (lightweight summaries)
  app.get('/api/admin/months', (_req, res) => {
    const rows = db
      .prepare('SELECT month, monthly_budget_fund, monthly_cash_used, copied_forward_from, historical_import, bills_json, updated_at, updated_by FROM admin_months ORDER BY month DESC')
      .all();
    const list = rows.map((r) => {
      const bills = JSON.parse(r.bills_json || '[]');
      const active = bills.filter((b) => b.status !== 'Paid Off');
      const totalBills = active.reduce((s, b) => s + Number(b.amount || 0), 0);
      const paidBills = active.filter((b) => b.status === 'Paid').reduce((s, b) => s + Number(b.amount || 0), 0);
      return {
        month: r.month,
        monthlyBudgetFund: r.monthly_budget_fund,
        monthlyCashUsed: r.monthly_cash_used,
        copiedForwardFrom: r.copied_forward_from,
        historicalImport: Boolean(r.historical_import),
        billCount: bills.length,
        paidCount: bills.filter((b) => b.status === 'Paid').length,
        totalBills: Math.round(totalBills * 100) / 100,
        paidBills: Math.round(paidBills * 100) / 100,
        updatedAt: r.updated_at,
        updatedBy: r.updated_by,
      };
    });
    res.json({ months: list });
  });

  // All admin months (for charts, card finder, balance progress)
  app.get('/api/admin/months-all', (_req, res) => {
    const rows = db.prepare('SELECT * FROM admin_months ORDER BY month ASC').all();
    const map = {};
    for (const r of rows) {
      map[r.month] = {
        month: r.month,
        monthlyBudgetFund: r.monthly_budget_fund,
        monthlyCashUsed: r.monthly_cash_used,
        copiedForwardFrom: r.copied_forward_from,
        deletedBillKeys: JSON.parse(r.deleted_keys_json || '[]'),
        deletedBillNames: JSON.parse(r.deleted_names_json || '[]'),
        historicalImport: Boolean(r.historical_import),
        bills: JSON.parse(r.bills_json || '[]'),
        updatedAt: r.updated_at,
        updatedBy: r.updated_by,
      };
    }
    res.json({ monthlyBudgets: map });
  });

  // Single admin month
  app.get('/api/admin/months/:month', (req, res) => {
    const { month } = req.params;
    const r = db.prepare('SELECT * FROM admin_months WHERE month = ?').get(month);
    if (!r) return res.status(404).json({ error: `Month ${month} not found.` });
    res.json({
      month: r.month,
      monthlyBudgetFund: r.monthly_budget_fund,
      monthlyCashUsed: r.monthly_cash_used,
      copiedForwardFrom: r.copied_forward_from,
      deletedBillKeys: JSON.parse(r.deleted_keys_json || '[]'),
      deletedBillNames: JSON.parse(r.deleted_names_json || '[]'),
      historicalImport: Boolean(r.historical_import),
      bills: JSON.parse(r.bills_json || '[]'),
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
    });
  });

  // Save admin month with audit trail and conflict protection
  app.put('/api/admin/months/:month', (req, res) => {
    const { month } = req.params;
    const {
      monthlyBudgetFund,
      monthlyCashUsed,
      bills,
      copiedForwardFrom,
      deletedBillKeys,
      deletedBillNames,
      expectedUpdatedAt,
      forceOverwrite,
      updatedBy,
      auditEntries,
      snapshotReason,
    } = req.body || {};

    if (!Array.isArray(bills)) {
      return res.status(400).json({ error: 'bills array is required.' });
    }

    const existing = db.prepare('SELECT * FROM admin_months WHERE month = ?').get(month);
    if (existing && expectedUpdatedAt && !forceOverwrite && existing.updated_at > expectedUpdatedAt) {
      return res.status(409).json({
        error: `Month ${month} was updated on the server at ${existing.updated_at}. Review before overwriting.`,
        serverUpdatedAt: existing.updated_at,
        serverMonth: {
          month: existing.month,
          monthlyBudgetFund: existing.monthly_budget_fund,
          monthlyCashUsed: existing.monthly_cash_used,
          bills: JSON.parse(existing.bills_json || '[]'),
          updatedAt: existing.updated_at,
        },
      });
    }

    const nowIso = new Date().toISOString();
    const actor = updatedBy || 'dglanville@gmail.com';

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare(`
        INSERT INTO admin_months (
          month, monthly_budget_fund, monthly_cash_used, copied_forward_from,
          deleted_keys_json, deleted_names_json, historical_import, bills_json, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
        ON CONFLICT(month) DO UPDATE SET
          monthly_budget_fund = excluded.monthly_budget_fund,
          monthly_cash_used = excluded.monthly_cash_used,
          copied_forward_from = excluded.copied_forward_from,
          deleted_keys_json = excluded.deleted_keys_json,
          deleted_names_json = excluded.deleted_names_json,
          bills_json = excluded.bills_json,
          updated_at = excluded.updated_at,
          updated_by = excluded.updated_by
      `).run(
        month,
        Number(monthlyBudgetFund ?? 5000),
        Number(monthlyCashUsed ?? 1000),
        copiedForwardFrom || null,
        JSON.stringify(deletedBillKeys || []),
        JSON.stringify(deletedBillNames || []),
        JSON.stringify(bills),
        nowIso,
        actor
      );

      // Update admin root updated_at + archive_version
      const newVersion = `${nowIso}:server`;
      db.prepare("UPDATE clients SET updated_at = ?, updated_by = ?, archive_version = ? WHERE client_id = 'admin'").run(
        nowIso,
        actor,
        newVersion
      );

      // Append audit entries if provided
      if (Array.isArray(auditEntries) && auditEntries.length > 0) {
        const insAudit = db.prepare(`
          INSERT OR REPLACE INTO admin_archives (kind, id, month, created_at, payload_json)
          VALUES ('billAuditLog', ?, ?, ?, ?)
        `);
        for (const entry of auditEntries) {
          insAudit.run(entry.id || crypto.randomUUID(), month, entry.changedAt || nowIso, JSON.stringify(entry));
        }
      }

      // Append snapshot if requested
      if (snapshotReason) {
        const snap = {
          id: crypto.randomUUID(),
          month,
          reason: snapshotReason,
          bills,
          createdAt: nowIso,
          createdByEmail: actor,
          createdByName: actor,
          clientId: 'admin',
        };
        db.prepare(`
          INSERT INTO admin_archives (kind, id, month, created_at, payload_json)
          VALUES ('billSnapshots', ?, ?, ?, ?)
        `).run(snap.id, month, nowIso, JSON.stringify(snap));
      }

      db.exec('COMMIT;');
      res.json({
        ok: true,
        month,
        billCount: bills.length,
        updatedAt: nowIso,
        archiveVersion: newVersion,
      });
    } catch (err) {
      db.exec('ROLLBACK;');
      res.status(500).json({ error: err.message });
    }
  });

  // Delete an admin month (e.g. Undo Copy To Next Month)
  app.delete('/api/admin/months/:month', (req, res) => {
    const { month } = req.params;
    db.prepare('DELETE FROM admin_months WHERE month = ?').run(month);
    res.json({ ok: true, deletedMonth: month });
  });

  // Archives (billSnapshots, billAuditLog, history)
  app.get('/api/admin/archives/:kind', (req, res) => {
    const { kind } = req.params;
    const limit = Math.min(Number(req.query.limit || 200), 1000);
    const rows = db
      .prepare('SELECT payload_json FROM admin_archives WHERE kind = ? ORDER BY created_at DESC LIMIT ?')
      .all(kind, limit);
    res.json({ items: rows.map((r) => JSON.parse(r.payload_json)) });
  });

  // Spending & Wells Fargo transactions
  app.get('/api/admin/spending', (req, res) => {
    const month = String(req.query.month || '');
    const scope = String(req.query.scope || 'month'); // 'month' | '12m' | 'all'
    let rows;
    if (scope === 'all') {
      rows = db.prepare('SELECT * FROM spending_transactions ORDER BY date DESC, sheet_row ASC').all();
    } else if (scope === '12m') {
      rows = db.prepare('SELECT * FROM spending_transactions ORDER BY date DESC, sheet_row ASC LIMIT 1500').all();
    } else if (month) {
      rows = db
        .prepare('SELECT * FROM spending_transactions WHERE month = ? ORDER BY date DESC, sheet_row ASC')
        .all(month);
    } else {
      rows = db.prepare('SELECT * FROM spending_transactions ORDER BY date DESC, sheet_row ASC LIMIT 500').all();
    }

    const catRow = db.prepare("SELECT value_json, updated_at FROM spending_meta WHERE key = 'categories'").get();
    const ovrRow = db.prepare("SELECT value_json FROM spending_meta WHERE key = 'overrides'").get();
    const planKey = month ? `plan:${month}` : 'plan:2026-12';
    const planRow = db.prepare('SELECT value_json FROM spending_meta WHERE key = ?').get(planKey);
    const lastJob = db
      .prepare("SELECT * FROM job_runs WHERE job_name IN ('checking-csv-import', 'budget-xlsx-import') ORDER BY finished_at DESC LIMIT 1")
      .get();

    res.json({
      transactions: rows.map((r) => ({
        id: r.id,
        date: r.date,
        description: r.description,
        deposit: r.deposit,
        deduct: r.deduct,
        balance: r.balance,
        category: r.category,
        kind: r.kind,
        sheetRow: r.sheet_row,
        sourceFile: r.source_file,
        importTime: r.import_time,
      })),
      categories: catRow ? JSON.parse(catRow.value_json) : [],
      overrides: ovrRow ? JSON.parse(ovrRow.value_json) : {},
      spendingPlan: planRow ? JSON.parse(planRow.value_json) : { month, items: [] },
      lastImport: lastJob || null,
    });
  });

  app.put('/api/admin/spending/override', (req, res) => {
    const { id, category, kind } = req.body || {};
    if (!id || !category) return res.status(400).json({ error: 'id and category required' });

    const nowIso = new Date().toISOString();
    const ovrRow = db.prepare("SELECT value_json FROM spending_meta WHERE key = 'overrides'").get();
    const overrides = ovrRow ? JSON.parse(ovrRow.value_json) : {};
    overrides[id] = category;

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare("INSERT OR REPLACE INTO spending_meta (key, value_json, updated_at) VALUES ('overrides', ?, ?)").run(
        JSON.stringify(overrides),
        nowIso
      );
      if (kind) {
        db.prepare('UPDATE spending_transactions SET category = ?, kind = ? WHERE id = ?').run(category, kind, id);
      } else {
        db.prepare('UPDATE spending_transactions SET category = ? WHERE id = ?').run(category, id);
      }
      db.exec('COMMIT;');
      res.json({ ok: true, id, category, updatedAt: nowIso });
    } catch (err) {
      db.exec('ROLLBACK;');
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/admin/spending/categories', (req, res) => {
    const { category } = req.body || {};
    const name = String(category || '').trim();
    if (!name) return res.status(400).json({ error: 'Category name is required.' });
    const nowIso = new Date().toISOString();
    const catRow = db.prepare("SELECT value_json FROM spending_meta WHERE key = 'categories'").get();
    const categories = catRow ? JSON.parse(catRow.value_json) : [];
    if (!categories.includes(name)) {
      categories.push(name);
      db.prepare("INSERT OR REPLACE INTO spending_meta (key, value_json, updated_at) VALUES ('categories', ?, ?)").run(
        JSON.stringify(categories),
        nowIso
      );
    }
    res.json({ ok: true, categories });
  });

  app.put('/api/admin/spending/plan/:month', (req, res) => {
    const { month } = req.params;
    const { items } = req.body || {};
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items array required' });
    const nowIso = new Date().toISOString();
    const plan = { month, items, updatedAt: nowIso };
    db.prepare('INSERT OR REPLACE INTO spending_meta (key, value_json, updated_at) VALUES (?, ?, ?)').run(
      `plan:${month}`,
      JSON.stringify(plan),
      nowIso
    );
    res.json({ ok: true, spendingPlan: plan });
  });

  // Home Helper Import endpoints
  app.post('/api/helper/import-checking-csv', (req, res) => {
    const startedAt = new Date().toISOString();
    const { csvText, fileName } = req.body || {};
    const safeName = fileName || 'Checking.csv';
    try {
      if (!csvText) return res.status(400).json({ error: 'No CSV content provided.' });
      const result = importCheckingCsvContent(csvText, safeName);
      console.log(`[import] checking-csv "${safeName}" -> ${result.status}: ${result.message}`);
      res.json(result);
    } catch (err) {
      const msg = err?.message || 'CSV import failed';
      console.error(`[import] checking-csv "${safeName}" failed:`, msg);
      try {
        db.prepare(`
          INSERT INTO job_runs (id, job_name, status, source_signature, record_count, message, started_at, finished_at)
          VALUES (?, 'checking-csv-import', 'failed', ?, 0, ?, ?, ?)
        `).run(crypto.randomUUID(), safeName, `${safeName}: ${msg}`, startedAt, new Date().toISOString());
      } catch {
        // ignore log error
      }
      res.status(400).json({ error: msg });
    }
  });

  app.post('/api/helper/import-budget-xlsx', (req, res) => {
    const startedAt = new Date().toISOString();
    const { base64, fileName } = req.body || {};
    const safeName = fileName || 'Budget-New.xlsx';
    try {
      if (!base64) return res.status(400).json({ error: 'No workbook data provided.' });
      const buf = Buffer.from(base64, 'base64');
      const result = importBudgetWorkbookBuffer(buf, safeName);
      console.log(`[import] budget-xlsx "${safeName}" -> ${result.status}: ${result.message}`);
      res.json(result);
    } catch (err) {
      const msg = err?.message || 'Workbook import failed';
      console.error(`[import] budget-xlsx "${safeName}" failed:`, msg);
      try {
        db.prepare(`
          INSERT INTO job_runs (id, job_name, status, source_signature, record_count, message, started_at, finished_at)
          VALUES (?, 'budget-xlsx-import', 'failed', ?, 0, ?, ?, ?)
        `).run(crypto.randomUUID(), safeName, `${safeName}: ${msg}`, startedAt, new Date().toISOString());
      } catch {
        // ignore log error
      }
      res.status(400).json({ error: msg });
    }
  });

  // Media blobs (Car Service invoices & Home Maintenance photos)
  app.get('/api/media/:id', (req, res) => {
    const row = db.prepare('SELECT * FROM media_blobs WHERE id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'Media not found' });
    res.json({
      id: row.id,
      kind: row.kind,
      name: row.name,
      mime: row.mime,
      dataUrl: `data:${row.mime};base64,${row.data_base64}`,
      createdAt: row.created_at,
    });
  });

  app.post('/api/media', (req, res) => {
    const { id, kind, vehicleId, recordId, name, mime, dataBase64 } = req.body || {};
    if (!dataBase64) return res.status(400).json({ error: 'dataBase64 required' });
    const mediaId = id || `media-${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();
    db.prepare(`
      INSERT OR REPLACE INTO media_blobs (id, kind, vehicle_id, record_id, name, mime, data_base64, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(mediaId, kind || 'attachment', vehicleId || '', recordId || '', name || mediaId, mime || 'image/jpeg', dataBase64, nowIso);
    res.json({ ok: true, id: mediaId, createdAt: nowIso });
  });

  // Home Heating Oil live local price lookup (NYSERDA Open Data + HomeHeat Yorktown Heights)
  let oilPriceCache = { ts: 0, payload: null };
  app.get('/api/oil/local-prices', async (req, res) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const now = Date.now();
    if (!forceRefresh && oilPriceCache.payload && now - oilPriceCache.ts < 10 * 60 * 1000) {
      return res.json(oilPriceCache.payload);
    }

    const fallback = {
      nyserda: {
        price: 5.15,
        date: '2026-12-14',
        statewidePrice: 5.05,
        sourceUrl: 'https://www.nyserda.ny.gov/Researchers-and-Policymakers/Energy-Prices/Home-Heating-Oil',
        live: false,
      },
      homeHeat: {
        url: 'https://www.gethomeheat.com/prices/ny/yorktown-heights',
        reportedAt: new Date().toISOString().slice(0, 10),
        suppliers: [
          { name: 'Barrco Fuel', city: 'Katonah', price: 3.9, phone: '(914) 200-1224', website: 'https://barrcofuel.com/', profileUrl: 'https://www.gethomeheat.com/supplier/barrco-fuel' },
          { name: 'Serv-All Fuel', city: 'Carmel', price: 3.93, phone: '(845) 855-3705', website: 'https://www.servallfuel.com', profileUrl: 'https://www.gethomeheat.com/supplier/serv-all-fuel' },
          { name: 'Stormville Oil', city: 'Stormville', price: 3.93, phone: '(845) 226-3100', website: 'https://www.stormvilleoil.com', profileUrl: 'https://www.gethomeheat.com/supplier/stormville-oil' },
          { name: 'Chrysalis Fuel', city: 'Cold Spring', price: 3.93, phone: '(845) 265-2002', website: 'https://www.chrysalisfuelinc.com', profileUrl: 'https://www.gethomeheat.com/supplier/chrysalis-fuel' },
        ],
        live: false,
      },
      fetchedAt: new Date().toISOString(),
    };

    const [nyRes, hhRes] = await Promise.allSettled([
      fetch('https://data.ny.gov/resource/rc94-5y2u.json?$order=date%20DESC&$limit=2', {
        signal: AbortSignal.timeout(5500),
      }).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`NYSERDA ${r.status}`)))),
      fetch('https://www.gethomeheat.com/prices/ny/yorktown-heights', {
        signal: AbortSignal.timeout(5500),
        headers: { 'User-Agent': 'BudgetAndNotifications/2.0' },
      }).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HomeHeat ${r.status}`)))),
    ]);

    const result = structuredClone(fallback);
    if (nyRes.status === 'fulfilled' && Array.isArray(nyRes.value) && nyRes.value[0]) {
      const latest = nyRes.value[0];
      const p = Number(latest.lower_hudson_average_gal);
      if (Number.isFinite(p) && p > 0) {
        result.nyserda = {
          price: p,
          date: String(latest.date || '').slice(0, 10) || fallback.nyserda.date,
          statewidePrice: Number(latest.new_york_statewide_average) || null,
          sourceUrl: fallback.nyserda.sourceUrl,
          live: true,
        };
      }
    }

    if (hhRes.status === 'fulfilled' && typeof hhRes.value === 'string') {
      const html = hhRes.value;
      const suppliers = [];
      const rowRe =
        /<tr[^>]*>[\s\S]*?href="([^"]*)"[^>]*class="supplier-profile-link"[^>]*>([^<]+)<\/a>[\s\S]*?supplier-city">([^<]*)<\/td>[\s\S]*?supplier-price">\$?([\d.]+)<\/td>(?:[\s\S]*?tel:[^"]*"[^>]*>([^<]*)<\/a>)?(?:[\s\S]*?href="(https?:\/\/[^"]+)"[^>]*class="website-link")?/g;
      for (const m of html.matchAll(rowRe)) {
        const priceNum = Number(m[4]);
        if (!Number.isFinite(priceNum) || priceNum <= 0) continue;
        const profPath = m[1]?.startsWith('http') ? m[1] : `https://www.gethomeheat.com${m[1] || '/prices/ny/yorktown-heights'}`;
        suppliers.push({
          name: m[2].trim(),
          city: m[3].trim(),
          price: priceNum,
          phone: (m[5] || '').trim(),
          website: (m[6] || '').trim(),
          profileUrl: profPath,
        });
      }
      // Fallback match if attribute order differs slightly
      if (suppliers.length === 0) {
        const altRe =
          /class="supplier-profile-link"[^>]*>([^<]+)<\/a>[\s\S]*?supplier-city">([^<]*)<\/td>[\s\S]*?supplier-price">\$?([\d.]+)<\/td>/g;
        for (const m of html.matchAll(altRe)) {
          const priceNum = Number(m[3]);
          if (Number.isFinite(priceNum) && priceNum > 0) {
            suppliers.push({
              name: m[1].trim(),
              city: m[2].trim(),
              price: priceNum,
              phone: '',
              website: '',
              profileUrl: 'https://www.gethomeheat.com/prices/ny/yorktown-heights',
            });
          }
        }
      }
      if (suppliers.length > 0) {
        suppliers.sort((a, b) => a.price - b.price);
        result.homeHeat = {
          url: fallback.homeHeat.url,
          reportedAt: new Date().toISOString().slice(0, 10),
          suppliers,
          live: true,
        };
      }
    }

    oilPriceCache = { ts: now, payload: result };
    res.json(result);
  });

  // Notifications & Deduplicated Alert Engine
  app.get('/api/notifications', (_req, res) => {
    const rules = db.prepare('SELECT payload_json FROM notification_rules').all().map((r) => JSON.parse(r.payload_json));
    const logs = db.prepare('SELECT * FROM notification_log ORDER BY sent_at DESC LIMIT 200').all();
    const evaluation = evaluateNotificationCandidates();
    res.json({ rules, logs, ...evaluation });
  });

  app.put('/api/notifications/rules/:id', (req, res) => {
    const { id } = req.params;
    const rule = req.body;
    if (!rule) return res.status(400).json({ error: 'Rule payload required' });
    const nowIso = new Date().toISOString();
    db.prepare('INSERT OR REPLACE INTO notification_rules (id, payload_json, updated_at) VALUES (?, ?, ?)').run(
      id,
      JSON.stringify(rule),
      nowIso
    );
    res.json({ ok: true, rule });
  });

  app.post('/api/notifications/dispatch', (req, res) => {
    const { dryRun, simulateFailure } = req.body || {};
    const result = dispatchPendingNotifications({ dryRun: Boolean(dryRun), simulateFailure: Boolean(simulateFailure) });
    res.json(result);
  });

  app.get('/api/notifications/admin-bill-digest', (req, res) => {
    const targetDate = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : null;
    const digest = buildAdminBillDueDigest(new Date(), targetDate);
    res.json(digest);
  });

  app.post('/api/notifications/admin-bill-digest', async (req, res) => {
    const { dryRun, force, targetDate } = req.body || {};
    const result = await sendAdminBillDueReminder({
      dryRun: Boolean(dryRun),
      force: Boolean(force),
      targetDate: typeof targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(targetDate) ? targetDate : null,
    });
    res.json(result);
  });

  // Backups & Admin JSON Transfer
  app.get('/api/backups', (_req, res) => {
    const rows = db.prepare('SELECT * FROM backups ORDER BY created_at DESC LIMIT 30').all();
    res.json({
      backups: rows.map((r) => ({
        id: r.id,
        createdAt: r.created_at,
        kind: r.kind,
        filePath: r.file_path,
        summary: JSON.parse(r.summary_json),
      })),
    });
  });

  app.post('/api/backups', (req, res) => {
    const { kind } = req.body || {};
    const backup = createServerBackup(kind || 'manual');
    res.json({ ok: true, backup });
  });

  app.get('/api/export/admin-transfer', (_req, res) => {
    const adminRow = db.prepare("SELECT * FROM clients WHERE client_id = 'admin'").get();
    const months = db.prepare('SELECT * FROM admin_months ORDER BY month DESC').all();
    const nowIso = new Date().toISOString();
    const monthlyBudgets = {};
    for (const m of months) {
      monthlyBudgets[m.month] = {
        month: m.month,
        monthlyBudgetFund: m.monthly_budget_fund,
        monthlyCashUsed: m.monthly_cash_used,
        copiedForwardFrom: m.copied_forward_from,
        deletedBillKeys: JSON.parse(m.deleted_keys_json || '[]'),
        deletedBillNames: JSON.parse(m.deleted_names_json || '[]'),
        historicalImport: Boolean(m.historical_import),
        bills: JSON.parse(m.bills_json || '[]'),
        updatedAt: m.updated_at,
        updatedBy: m.updated_by,
      };
    }
    const adminState = adminRow ? JSON.parse(adminRow.state_json) : {};
    res.json({
      format: 'admin-json-transfer-v2',
      schemaVersion: 2,
      clientId: 'admin',
      exportTime: nowIso,
      sourceSaveTime: adminRow?.updated_at || nowIso,
      sourceArchiveVersion: adminRow?.archive_version || '',
      state: {
        ...adminState,
        monthlyBudgets,
      },
    });
  });

  app.post('/api/import/admin-transfer', (req, res) => {
    const { transfer, actor } = req.body || {};
    if (!transfer || !transfer.state || !transfer.state.monthlyBudgets) {
      return res.status(400).json({ error: 'Invalid Admin JSON transfer schema: missing state.monthlyBudgets.' });
    }
    const backupBefore = createServerBackup('pre-import-auto');
    const nowIso = new Date().toISOString();
    const who = actor || 'dglanville@gmail.com';
    const monthlyBudgets = transfer.state.monthlyBudgets;
    const rootState = { ...transfer.state };
    delete rootState.monthlyBudgets;
    delete rootState.billSnapshots;
    delete rootState.billAuditLog;
    delete rootState.history;

    db.exec('BEGIN IMMEDIATE;');
    try {
      db.prepare("UPDATE clients SET state_json = ?, updated_at = ?, updated_by = ? WHERE client_id = 'admin'").run(
        JSON.stringify(rootState),
        nowIso,
        who,
        'admin'
      );
      const upsertMonth = db.prepare(`
        INSERT OR REPLACE INTO admin_months (
          month, monthly_budget_fund, monthly_cash_used, copied_forward_from,
          deleted_keys_json, deleted_names_json, historical_import, bills_json, updated_at, updated_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      let monthCount = 0;
      let billCount = 0;
      for (const [ym, mb] of Object.entries(monthlyBudgets)) {
        if (!/^\d{4}-\d{2}$/.test(ym)) continue;
        const bills = Array.isArray(mb.bills) ? mb.bills : [];
        upsertMonth.run(
          ym,
          Number(mb.monthlyBudgetFund ?? 5000),
          Number(mb.monthlyCashUsed ?? 1000),
          mb.copiedForwardFrom || null,
          JSON.stringify(mb.deletedBillKeys || []),
          JSON.stringify(mb.deletedBillNames || []),
          mb.historicalImport ? 1 : 0,
          JSON.stringify(bills),
          nowIso,
          who
        );
        monthCount++;
        billCount += bills.length;
      }
      db.exec('COMMIT;');
      res.json({
        ok: true,
        importedAt: nowIso,
        monthCount,
        billCount,
        rollbackBackupId: backupBefore.id,
      });
    } catch (err) {
      db.exec('ROLLBACK;');
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/backups/restore', (req, res) => {
    const { backupId } = req.body || {};
    const row = db.prepare('SELECT * FROM backups WHERE id = ?').get(backupId);
    if (!row || !fs.existsSync(row.file_path)) {
      return res.status(404).json({ error: 'Backup file not found.' });
    }
    const parsed = JSON.parse(fs.readFileSync(row.file_path, 'utf-8'));
    const nowIso = new Date().toISOString();
    db.exec('BEGIN IMMEDIATE;');
    try {
      for (const [cid, cdata] of Object.entries(parsed.clients || {})) {
        db.prepare('UPDATE clients SET state_json = ?, updated_at = ?, updated_by = ? WHERE client_id = ?').run(
          JSON.stringify(cdata.state),
          nowIso,
          cdata.updatedBy || 'restore',
          cid
        );
      }
      for (const m of parsed.adminMonths || []) {
        db.prepare(`
          INSERT OR REPLACE INTO admin_months (
            month, monthly_budget_fund, monthly_cash_used, copied_forward_from,
            deleted_keys_json, deleted_names_json, historical_import, bills_json, updated_at, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          m.month,
          m.monthlyBudgetFund,
          m.monthlyCashUsed,
          m.copiedForwardFrom || null,
          JSON.stringify(m.deletedBillKeys || []),
          JSON.stringify(m.deletedBillNames || []),
          m.historicalImport ? 1 : 0,
          JSON.stringify(m.bills || []),
          nowIso,
          m.updatedBy || 'restore'
        );
      }
      db.exec('COMMIT;');
      res.json({ ok: true, restoredBackupId: backupId, restoredAt: nowIso });
    } catch (err) {
      db.exec('ROLLBACK;');
      res.status(500).json({ error: err.message });
    }
  });

  app.get('/api/jobs', (_req, res) => {
    const rows = db.prepare('SELECT * FROM job_runs ORDER BY finished_at DESC LIMIT 50').all();
    res.json({ jobs: rows });
  });

  // Read-only SQLite explorer endpoints
  app.get('/api/sqlite/tables', (_req, res) => {
    try {
      res.json(listSqliteTables());
    } catch (err) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post('/api/sqlite/query', (req, res) => {
    const { sql, maxRows } = req.body || {};
    try {
      res.json(executeReadOnlySqliteQuery(sql, maxRows));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.use('/api', (req, res) => {
    res.status(404).json({
      error: `API endpoint "${req.originalUrl}" not found on this server process. Restart the local server if you recently updated it.`,
    });
  });

  // Serve built static frontend when dist exists (never cache index.html or sw.js)
  const distDir = path.join(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('index.html') || filePath.endsWith('sw.js') || filePath.endsWith('version.json')) {
            res.setHeader('Cache-Control', 'no-store, must-revalidate');
          }
        },
      })
    );
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/')) return next();
      res.setHeader('Cache-Control', 'no-store, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  return app;
}

// Start server only when executed directly
if (process.argv[1] && (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1].endsWith('index.mjs'))) {
  loadLocalEnv();
  const app = createApp();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[server] Budget & Notifications listening on http://localhost:${PORT} (LAN accessible on 0.0.0.0:${PORT})`);
  });

  // Check every 60s if NY local time has reached configured daily run time (default 18:30 / 6:30 PM)
  let lastMissingCredsDate = '';
  const checkDailyReminder = async () => {
    try {
      const now = new Date();
      const preview = buildAdminBillDueDigest(now);
      if (!preview.enabled || preview.alreadySent || preview.dueBills.length === 0) return;
      if (lastMissingCredsDate === preview.dateKey && !(process.env.SMTP_USER && process.env.SMTP_PASS)) {
        return;
      }
      if (nyTimeHHMM(now) >= preview.runTimeLocal) {
        const res = await sendAdminBillDueReminder();
        if (res.status === 'failed' && String(res.error || '').includes('SMTP credentials missing')) {
          lastMissingCredsDate = preview.dateKey;
        }
        console.log('[scheduler] 6:30 PM Admin bill due reminder result:', res.status, res.message || res.error || '');
      }
    } catch (err) {
      console.error('[scheduler] Admin bill reminder check error:', err);
    }
  };
  setInterval(checkDailyReminder, 60 * 1000);
}
