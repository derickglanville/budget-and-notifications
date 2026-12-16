import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getDb } from './db.mjs';

const DEFAULT_SEED_FILE = path.join(process.cwd(), 'app-complete-data-2026-12-16.json');

export function computeTransactionId(tx, indexFallback = 0) {
  const base = [
    String(tx.date || '').trim(),
    String(tx.description || '').trim().toUpperCase(),
    tx.deposit !== null && tx.deposit !== undefined ? Number(tx.deposit).toFixed(2) : '',
    tx.deduct !== null && tx.deduct !== undefined ? Number(tx.deduct).toFixed(2) : '',
    tx.balance !== null && tx.balance !== undefined ? Number(tx.balance).toFixed(2) : '',
    String(tx.sheetRow ?? indexFallback),
  ].join('|');
  return crypto.createHash('sha256').update(base).digest('hex');
}

export function seedDatabaseFromFile(seedFilePath = DEFAULT_SEED_FILE, { force = false } = {}) {
  const db = getDb();
  if (!force) {
    const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM clients').get();
    if (countRow && countRow.cnt > 0) {
      return { seeded: false, reason: 'already_populated' };
    }
  }

  if (!fs.existsSync(seedFilePath)) {
    return { seeded: false, reason: 'seed_file_missing', path: seedFilePath };
  }

  const raw = fs.readFileSync(seedFilePath, 'utf-8');
  const data = JSON.parse(raw);
  const nowIso = new Date().toISOString();

  db.exec('BEGIN IMMEDIATE;');
  try {
    if (force) {
      // Clear seeded tables atomically while keeping backup metadata intact
      db.exec(`
        DELETE FROM clients;
        DELETE FROM admin_months;
        DELETE FROM admin_archives;
        DELETE FROM spending_transactions;
        DELETE FROM spending_meta;
        DELETE FROM media_blobs;
        DELETE FROM notification_rules;
        DELETE FROM notification_log;
        DELETE FROM job_runs;
      `);
    }
    const insertClient = db.prepare(`
      INSERT OR REPLACE INTO clients (client_id, updated_at, updated_by, pin_code, archive_version, state_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const defaultPins = {
      patrick: '',
      theodore: process.env.THEODORE_PIN || '1999',
      admin: process.env.ADMIN_PIN || '2026',
    };

    for (const clientId of ['patrick', 'theodore', 'admin']) {
      const clientObj = data.clients?.[clientId];
      if (!clientObj) continue;
      const sourceState =
        clientId === 'admin'
          ? { ...(clientObj.hydrated_state || clientObj.state || {}) }
          : { ...(clientObj.state || {}) };

      // Extract heavy monthlyBudgets & archives out of admin root state_json so root stays compact
      if (clientId === 'admin') {
        const monthlyBudgets = sourceState.monthlyBudgets || {};
        const historyDocs = data.adminBudgetHistory || {};

        const insertMonth = db.prepare(`
          INSERT OR REPLACE INTO admin_months (
            month, monthly_budget_fund, monthly_cash_used, copied_forward_from,
            deleted_keys_json, deleted_names_json, historical_import, bills_json, updated_at, updated_by
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        // First insert historical budget months (2021-06 to 2026-06)
        for (const [yr, doc] of Object.entries(historyDocs)) {
          if (yr === 'manifest' || !doc?.months) continue;
          for (const [ym, mb] of Object.entries(doc.months)) {
            insertMonth.run(
              ym,
              Number(mb.monthlyBudgetFund ?? 5000),
              Number(mb.monthlyCashUsed ?? 1000),
              mb.copiedForwardFrom || null,
              JSON.stringify(mb.deletedBillKeys || []),
              JSON.stringify(mb.deletedBillNames || []),
              mb.historicalImport ? 1 : 1,
              JSON.stringify(mb.bills || []),
              clientObj.updated_at || nowIso,
              clientObj.updated_by || 'dglanville@gmail.com'
            );
          }
        }

        // Then upsert authoritative admin monthlyBudgets (69 months)
        for (const [ym, mb] of Object.entries(monthlyBudgets)) {
          if (!/^\d{4}-\d{2}$/.test(ym)) continue;
          insertMonth.run(
            ym,
            Number(mb.monthlyBudgetFund ?? 5000),
            Number(mb.monthlyCashUsed ?? 1000),
            mb.copiedForwardFrom || null,
            JSON.stringify(mb.deletedBillKeys || []),
            JSON.stringify(mb.deletedBillNames || []),
            mb.historicalImport ? 1 : 0,
            JSON.stringify(mb.bills || []),
            clientObj.updated_at || nowIso,
            clientObj.updated_by || 'dglanville@gmail.com'
          );
        }

        // Store archives (billSnapshots, billAuditLog, history)
        const insertArchive = db.prepare(`
          INSERT OR REPLACE INTO admin_archives (kind, id, month, created_at, payload_json)
          VALUES (?, ?, ?, ?, ?)
        `);

        for (const snap of sourceState.billSnapshots || []) {
          insertArchive.run(
            'billSnapshots',
            snap.id || crypto.randomUUID(),
            snap.month || '',
            snap.createdAt || nowIso,
            JSON.stringify(snap)
          );
        }
        for (const audit of sourceState.billAuditLog || []) {
          insertArchive.run(
            'billAuditLog',
            audit.id || crypto.randomUUID(),
            audit.month || '',
            audit.changedAt || nowIso,
            JSON.stringify(audit)
          );
        }
        for (const hist of sourceState.history || []) {
          insertArchive.run(
            'history',
            hist.id || crypto.randomUUID(),
            '',
            hist.createdAt || nowIso,
            JSON.stringify(hist)
          );
        }

        // Attach homeMaintenance & cellphoneHistoryNotes from trackerStateDocuments
        if (data.trackerStateDocuments?.['admin-home-maintenance']) {
          sourceState.homeMaintenance = data.trackerStateDocuments['admin-home-maintenance'];
        }
        if (data.trackerStateDocuments?.['cellphone-history-notes']) {
          sourceState.cellphoneHistoryNotes = data.trackerStateDocuments['cellphone-history-notes'].notes || [];
        }

        // Keep compact root for Admin (monthlyBudgets & archives queried via dedicated endpoints)
        delete sourceState.monthlyBudgets;
        delete sourceState.billSnapshots;
        delete sourceState.billAuditLog;
        delete sourceState.history;
      }

      insertClient.run(
        clientId,
        clientObj.updated_at || nowIso,
        clientObj.updated_by || 'system',
        defaultPins[clientId] || '',
        clientObj.archive_version || `${nowIso}:seed`,
        JSON.stringify(sourceState)
      );
    }

    // Seed decrypted Spending transactions (1,047 rows) & categories/overrides/plan
    const spendingMeta = db.prepare(`
      INSERT OR REPLACE INTO spending_meta (key, value_json, updated_at) VALUES (?, ?, ?)
    `);
    const catDoc = data.trackerStateDocuments?.['admin-glanville-spending-categories'];
    const overrides = catDoc?.overrides || {};
    spendingMeta.run(
      'categories',
      JSON.stringify(catDoc?.categories || [
        'Shopping and home',
        'Subscription',
        'Social Security Payment',
        'Dining',
        'Credit-card and loan payments',
        'ATM Withdrawal',
        'Zelle',
        'Groceries',
        'Transportation',
        'Utilities and subscriptions',
        'Medical',
        'Own-account transfer',
        'Deposit / other',
        'Other / review',
      ]),
      catDoc?.updatedAt || nowIso
    );
    spendingMeta.run('overrides', JSON.stringify(overrides), catDoc?.updatedAt || nowIso);

    for (const [docKey, docVal] of Object.entries(data.trackerStateDocuments || {})) {
      if (docKey.startsWith('admin-glanville-spending-plan-')) {
        const month = docVal.month || docKey.replace('admin-glanville-spending-plan-', '');
        spendingMeta.run(
          `plan:${month}`,
          JSON.stringify({ month, items: docVal.items || [], updatedAt: docVal.updatedAt || nowIso }),
          docVal.updatedAt || nowIso
        );
      }
    }

    const insertTx = db.prepare(`
      INSERT OR REPLACE INTO spending_transactions (
        id, year, month, date, description, deposit, deduct, balance, category, kind,
        sheet_row, source_file, import_time, content_hash
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const spendingRows = data.decryptedSpending?.['admin-glanville-spending-2026'] || [];
    spendingRows.forEach((tx, idx) => {
      const id = computeTransactionId(tx, idx);
      const dateStr = String(tx.date || '2026-01-01').slice(0, 10);
      const month = dateStr.slice(0, 7);
      const year = Number(dateStr.slice(0, 4)) || 2026;
      const effectiveCategory = overrides[id] || tx.category || 'Other / review';
      insertTx.run(
        id,
        year,
        month,
        dateStr,
        String(tx.description || ''),
        tx.deposit !== null && tx.deposit !== undefined ? Number(tx.deposit) : null,
        tx.deduct !== null && tx.deduct !== undefined ? Number(tx.deduct) : null,
        tx.balance !== null && tx.balance !== undefined ? Number(tx.balance) : null,
        effectiveCategory,
        String(tx.kind || 'other'),
        tx.sheetRow ?? idx + 1,
        'Budget-New.xlsx',
        data.exportedAt || nowIso,
        id
      );
    });

    // Seed media blobs (Car service invoice images)
    const insertMedia = db.prepare(`
      INSERT OR REPLACE INTO media_blobs (id, kind, vehicle_id, record_id, name, mime, data_base64, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const [docKey, docVal] of Object.entries(data.trackerStateDocuments || {})) {
      if (docKey.startsWith('car-service-invoice-') && (docVal.enhancedBase64 || docVal.originalBase64)) {
        insertMedia.run(
          docKey,
          docVal.kind || 'car-service-invoice',
          docVal.vehicleId || '',
          docVal.recordId || '',
          docVal.name || docKey,
          docVal.enhancedMime || docVal.originalMime || 'image/jpeg',
          docVal.enhancedBase64 || docVal.originalBase64,
          docVal._create_time || nowIso
        );
      }
    }

    // Seed default Notification Rules per Spec Sections 6, 7, 11, 13
    const defaultRules = [
      {
        id: 'rule-admin-bill-due',
        ruleKey: 'admin-bill-due',
        name: 'Admin Bill Due Reminder',
        daysBefore: 3,
        enabled: true,
        runTimeLocal: '18:30',
        recipient: 'dglanville@gmail.com',
        description: 'Daily 6:30 PM ET check for unpaid Admin bills due within configured window.',
      },
      {
        id: 'rule-home-insurance',
        ruleKey: 'home-insurance-due',
        name: 'Home Insurance Due (Homesite / GEICO)',
        daysBefore: 3,
        enabled: true,
        runTimeLocal: '09:00',
        recipient: 'dglanville@gmail.com',
        description: 'Sent 3 days before unpaid Homesite/GEICO installment due date (with weekend handling).',
      },
      {
        id: 'rule-yorktown-tax',
        ruleKey: 'yorktown-tax-due',
        name: 'Yorktown School & Property Tax Due',
        daysBefore: 7,
        enabled: true,
        runTimeLocal: '09:00',
        recipient: 'dglanville@gmail.com',
        description: 'Sent 7 days before unpaid School or Property Tax due date.',
      },
      {
        id: 'rule-verizon-promo',
        ruleKey: 'verizon-promo-expiry',
        name: 'Verizon Promotional Discount Expiry',
        daysBefore: 14,
        enabled: true,
        runTimeLocal: '09:00',
        recipient: 'dglanville@gmail.com',
        description: 'Alerts before stated promo expiration with monthly savings at risk.',
      },
      {
        id: 'rule-heating-oil',
        ruleKey: 'home-oil-low',
        name: 'Home Heating Oil Reserve Alert (<25%)',
        daysBefore: 0,
        enabled: true,
        runTimeLocal: '09:00',
        recipient: 'dglanville@gmail.com',
        description: 'Triggers when estimated or physical gauge reading drops below 25% reserve.',
      },
      {
        id: 'rule-mom-meds',
        ruleKey: 'mom-medication-refill',
        name: 'Mom Medication Refill Cycle',
        daysBefore: 5,
        enabled: true,
        runTimeLocal: '09:00',
        recipient: 'patrick.glanville@gmail.com',
        description: 'Alerts 5 days before 30/90-day refill cycle based on lastRefillDate.',
      },
    ];
    const insertRule = db.prepare(`
      INSERT OR REPLACE INTO notification_rules (id, payload_json, updated_at) VALUES (?, ?, ?)
    `);
    for (const r of defaultRules) {
      insertRule.run(r.id, JSON.stringify(r), nowIso);
    }

    db.exec('COMMIT;');
    return {
      seeded: true,
      forced: force,
      spendingRows: spendingRows.length,
      adminMonths: Object.keys(data.clients?.admin?.hydrated_state?.monthlyBudgets || {}).length,
    };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function seedDatabaseIfEmpty(seedFilePath = DEFAULT_SEED_FILE) {
  return seedDatabaseFromFile(seedFilePath, { force: false });
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const fileIdx = args.indexOf('--file');
  const targetFile = fileIdx >= 0 && args[fileIdx + 1] ? path.resolve(args[fileIdx + 1]) : DEFAULT_SEED_FILE;
  const result = seedDatabaseFromFile(targetFile, { force });
  console.log('[seed]', result);
}
