import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { getDb, BACKUP_DIR } from './db.mjs';
import { computeTransactionId } from './seed.mjs';

const xlsxLib = XLSX.default || XLSX;

export function classifyBankTransaction(description, deposit, deduct) {
  const desc = String(description || '').toUpperCase();
  const isOutflow = deduct !== null && deduct !== undefined && Number(deduct) < 0;
  const isInflow = deposit !== null && deposit !== undefined && Number(deposit) > 0;

  if (desc.includes('ONLINE TRANSFER') || desc.includes('TRANSFER TO') || desc.includes('TRANSFER FROM')) {
    return { kind: 'transfer', category: 'Own-account transfer' };
  }
  if (
    desc.includes('CHASE CREDIT') ||
    desc.includes('CAPITAL ONE') ||
    desc.includes('CITI CARD') ||
    desc.includes('AMEX') ||
    desc.includes('AMERICAN EXPRESS') ||
    desc.includes('DISCOVER') ||
    desc.includes('BARCLAYCARD') ||
    desc.includes('SYNCHRONY') ||
    desc.includes('GREENSKY') ||
    desc.includes('LOAN PMT') ||
    desc.includes('MARCUS')
  ) {
    return { kind: 'debt', category: 'Credit-card and loan payments' };
  }
  if (desc.includes('ZELLE')) {
    // Section 8: Zelle classified by actual direction/purpose rather than assuming purchase
    if (isInflow) {
      return { kind: 'other', category: 'Deposit / other' };
    }
    if (desc.includes('PATRICK') || desc.includes('DERICK') || desc.includes('THEODORE') || desc.includes('GLANVILLE')) {
      return { kind: 'transfer', category: 'Own-account transfer' };
    }
    return { kind: 'spending', category: 'Zelle' };
  }
  if (isInflow && !isOutflow) {
    return { kind: 'other', category: 'Deposit / other' };
  }
  if (desc.includes('WHOLEFDS') || desc.includes('SHOPRITE') || desc.includes('ACME') || desc.includes('STOP & SHOP') || desc.includes('COSTCO') || desc.includes('BJ')) {
    return { kind: 'spending', category: 'Groceries' };
  }
  if (desc.includes('CON ED') || desc.includes('VERIZON') || desc.includes('YOUTUBE') || desc.includes('NETFLIX') || desc.includes('OPTIMUM')) {
    return { kind: 'spending', category: 'Utilities and subscriptions' };
  }
  if (desc.includes('EXXON') || desc.includes('SHELL') || desc.includes('MOBIL') || desc.includes('EZPASS') || desc.includes('UBER')) {
    return { kind: 'spending', category: 'Transportation' };
  }
  if (desc.includes('CVS') || desc.includes('WALGREENS') || desc.includes('PHARMACY') || desc.includes('HOSPITAL') || desc.includes('MEDICAL')) {
    return { kind: 'spending', category: 'Medical' };
  }
  if (isOutflow) {
    return { kind: 'spending', category: 'Other / review' };
  }
  return { kind: 'other', category: 'Deposit / other' };
}

function parseFlexibleDate(val) {
  if (!val && val !== 0) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const parsed = xlsxLib?.SSF?.parse_date_code?.(val);
    if (parsed && parsed.y >= 1990 && parsed.y <= 2100) {
      return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
    if (val >= 61 && val < 80000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + Math.trunc(val) * 86400000);
      if (!Number.isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
    }
  }
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const mdy = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})(?:\s.*)?$/);
  if (mdy) {
    const yr = mdy[3].length === 2 ? (Number(mdy[3]) >= 70 ? `19${mdy[3]}` : `20${mdy[3]}`) : mdy[3];
    return `${yr}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}`;
  }
  return '';
}

function parseMoneyCell(val) {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  const raw = String(val).trim();
  if (!raw) return null;
  const isParensNeg = /^\(.*\)$/.test(raw);
  const cleaned = raw.replace(/[$,()\s]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  return isParensNeg && num > 0 ? -num : num;
}

/**
 * Idempotent CSV importer (Section 8 & 17: Discovered -> Validating -> Staged -> Committed -> Synced).
 * Preserves persisted category overrides when bank-derived transaction identity matches.
 */
export function importCheckingCsvContent(csvText, sourceFilename = 'Checking.csv') {
  const db = getDb();
  const startedAt = new Date().toISOString();
  const contentHash = crypto.createHash('sha256').update(csvText).digest('hex');

  const priorRun = db
    .prepare("SELECT id, finished_at FROM job_runs WHERE job_name = 'checking-csv-import' AND source_signature = ? AND status = 'success'")
    .get(contentHash);
  if (priorRun) {
    return {
      status: 'already_processed',
      message: `Checking CSV "${sourceFilename}" was already processed at ${priorRun.finished_at}. No duplicate rows added.`,
      sourceFilename,
      contentHash,
      insertedCount: 0,
      retainedCount: 0,
    };
  }

  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    throw new Error('CSV file is empty.');
  }

  // Parse CSV rows cleanly
  const parseCsvLine = (line) => {
    const out = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const firstCols = parseCsvLine(lines[0]).map((c) => c.toLowerCase());
  const hasHeader = firstCols.some((c) => c.includes('date') || c.includes('amount') || c.includes('description'));
  const startIdx = hasHeader ? 1 : 0;

  const overridesRow = db.prepare("SELECT value_json FROM spending_meta WHERE key = 'overrides'").get();
  const overrides = overridesRow ? JSON.parse(overridesRow.value_json) : {};

  const staged = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length < 3) continue;
    // Standard Wells Fargo Checking CSV: Date, Amount, *, CheckNum, Description (or Date, Description, Deposit, Deduct, Balance)
    let dateISO = parseFlexibleDate(cols[0]);
    if (!dateISO) continue;
    let description = '';
    let deposit = null;
    let deduct = null;
    let balance = null;

    const secondIsNum = parseMoneyCell(cols[1]) !== null && isNaN(Number(cols[1])) === false || /^[-+$(\d,.\s)]+$/.test(String(cols[1] || ''));
    if (cols.length >= 4 && (cols[2] === '*' || cols[2] === '' || secondIsNum)) {
      const amt = parseMoneyCell(cols[1]);
      description = cols[4] || cols[3] || '';
      if (amt !== null) {
        if (amt >= 0) deposit = amt;
        else deduct = amt;
      }
      const maybeBal = cols.length >= 6 ? parseMoneyCell(cols[5]) : null;
      if (maybeBal !== null) balance = maybeBal;
    } else {
      description = cols[1] || '';
      const amt1 = parseMoneyCell(cols[2]);
      const amt2 = parseMoneyCell(cols[3]);
      const b = parseMoneyCell(cols[4]);
      if (amt1 !== null) {
        if (amt1 < 0) deduct = amt1;
        else deposit = amt1;
      }
      if (amt2 !== null) deduct = amt2 > 0 ? -amt2 : amt2;
      if (b !== null) balance = b;
    }

    if (!description) continue;
    // Skip pending rows if explicitly marked pending
    if (/\bPENDING\b/i.test(description)) continue;

    const classified = classifyBankTransaction(description, deposit, deduct);
    const txBase = { date: dateISO, description, deposit, deduct, balance, sheetRow: i + 1 };
    const id = computeTransactionId(txBase, i + 1);
    staged.push({
      id,
      year: Number(dateISO.slice(0, 4)),
      month: dateISO.slice(0, 7),
      date: dateISO,
      description,
      deposit,
      deduct,
      balance,
      category: overrides[id] || classified.category,
      kind: classified.kind,
      sheetRow: i + 1,
      sourceFile: sourceFilename,
      importTime: startedAt,
      contentHash,
    });
  }

  if (staged.length === 0) {
    throw new Error('CSV header mismatch or no posted/approved rows found.');
  }

  const insertTx = db.prepare(`
    INSERT INTO spending_transactions (
      id, year, month, date, description, deposit, deduct, balance, category, kind,
      sheet_row, source_file, import_time, content_hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      source_file = excluded.source_file,
      import_time = excluded.import_time
  `);

  let insertedCount = 0;
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const row of staged) {
      const existing = db.prepare('SELECT id FROM spending_transactions WHERE id = ?').get(row.id);
      if (!existing) insertedCount++;
      insertTx.run(
        row.id,
        row.year,
        row.month,
        row.date,
        row.description,
        row.deposit,
        row.deduct,
        row.balance,
        row.category,
        row.kind,
        row.sheetRow,
        row.sourceFile,
        row.importTime,
        row.contentHash
      );
    }
    const finishedAt = new Date().toISOString();
    db.prepare(`
      INSERT INTO job_runs (id, job_name, status, source_signature, record_count, message, started_at, finished_at)
      VALUES (?, 'checking-csv-import', 'success', ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      contentHash,
      staged.length,
      `Imported ${insertedCount} new posted rows (${staged.length} total retained) from ${sourceFilename}`,
      startedAt,
      finishedAt
    );
    db.exec('COMMIT;');
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }

  const latestDate = staged.reduce((max, r) => (r.date > max ? r.date : max), '');
  return {
    status: 'synced',
    message: `Imported ${insertedCount} new posted rows (${staged.length} total retained${latestDate ? `, latest ${latestDate}` : ''}) from ${sourceFilename}.`,
    sourceFilename,
    contentHash,
    insertedCount,
    updatedCount: staged.length - insertedCount,
    retainedCount: staged.length,
    latestDate: latestDate || null,
    importedAt: startedAt,
  };
}

/**
 * Workbook (.xlsx) Wells Fargo importer.
 */
export function importBudgetWorkbookBuffer(buffer, sourceFilename = 'Budget-New.xlsx') {
  const db = getDb();
  const startedAt = new Date().toISOString();
  const contentHash = crypto.createHash('sha256').update(buffer).digest('hex');

  const priorRun = db
    .prepare("SELECT id, finished_at, record_count, message FROM job_runs WHERE job_name = 'budget-xlsx-import' AND source_signature = ? AND status = 'success'")
    .get(contentHash);
  if (priorRun) {
    const latestRow = db.prepare('SELECT MAX(date) AS latest FROM spending_transactions').get();
    return {
      status: 'already_processed',
      message: `Workbook "${sourceFilename}" matches committed import from ${priorRun.finished_at} (${priorRun.record_count} rows already saved).`,
      sourceFilename,
      contentHash,
      insertedCount: 0,
      updatedCount: 0,
      retainedCount: priorRun.record_count || 0,
      latestDate: latestRow?.latest || null,
      importedAt: priorRun.finished_at,
    };
  }

  const wb = XLSX.read(buffer, { type: 'buffer', cellDates: false });
  const findHeaderRow = (sheetRows) =>
    sheetRows.findIndex(
      (r) =>
        Array.isArray(r) &&
        r.some((c) => /date/i.test(String(c || ''))) &&
        r.some((c) => /desc/i.test(String(c || '')))
    );

  let wsName = wb.SheetNames.find((n) => /wells\s*fargo/i.test(n));
  if (!wsName) {
    wsName = wb.SheetNames.find((n) => {
      const sheetRows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null });
      return findHeaderRow(sheetRows.slice(0, 20)) >= 0;
    });
  }
  if (!wsName) {
    throw new Error(
      `Wrong worksheet: "${sourceFilename}" has [${wb.SheetNames.join(', ')}] and no "Wells Fargo" or Date/Description transaction sheet.`
    );
  }

  const ws = wb.Sheets[wsName];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: null });
  const overridesRow = db.prepare("SELECT value_json FROM spending_meta WHERE key = 'overrides'").get();
  const overrides = overridesRow ? JSON.parse(overridesRow.value_json) : {};

  let headerIdx = findHeaderRow(rows);
  if (headerIdx < 0) headerIdx = 0;

  // Map header columns dynamically instead of relying on fixed positional indexes
  const headerCells = Array.isArray(rows[headerIdx]) ? rows[headerIdx].map((c) => String(c || '').trim().toLowerCase()) : [];
  const findCol = (re, fallback) => {
    const idx = headerCells.findIndex((c) => re.test(c));
    return idx >= 0 ? idx : fallback;
  };
  const dateCol = findCol(/\bdate\b/, 0);
  const descCol = findCol(/desc/, 1);
  const depositCol = findCol(/deposit|credit|\binflow\b/, 2);
  const deductCol = findCol(/deduct|withdraw|debit|outflow/, 3);
  const amountCol = headerCells.findIndex((c) => c === 'amount' || c === 'amt');
  const balanceCol = findCol(/bal/, 4);
  const categoryCol = findCol(/cat/, 5);

  const staged = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 2) continue;
    const dateISO = parseFlexibleDate(r[dateCol]);
    if (!dateISO) continue;
    const description = String(r[descCol] || '').trim();
    if (!description) continue;

    let deposit = parseMoneyCell(r[depositCol]);
    const deductRaw = parseMoneyCell(r[deductCol]);
    let deduct = deductRaw !== null ? (deductRaw > 0 ? -deductRaw : deductRaw) : null;

    if (deposit === null && deduct === null && amountCol >= 0) {
      const singleAmt = parseMoneyCell(r[amountCol]);
      if (singleAmt !== null) {
        if (singleAmt >= 0) deposit = singleAmt;
        else deduct = singleAmt;
      }
    }

    const balance = parseMoneyCell(r[balanceCol]);
    const classified = classifyBankTransaction(description, deposit, deduct);
    const id = computeTransactionId({ date: dateISO, description, deposit, deduct, balance, sheetRow: i + 1 }, i + 1);
    const rawCat = String(r[categoryCol] || '').trim();
    staged.push({
      id,
      year: Number(dateISO.slice(0, 4)),
      month: dateISO.slice(0, 7),
      date: dateISO,
      description,
      deposit,
      deduct,
      balance,
      category: overrides[id] || rawCat || classified.category,
      kind: classified.kind,
      sheetRow: i + 1,
      sourceFile: sourceFilename,
      importTime: startedAt,
      contentHash,
    });
  }

  if (staged.length === 0) {
    throw new Error(`No valid Wells Fargo transaction rows found in "${sourceFilename}" (sheet "${wsName}").`);
  }

  const findById = db.prepare('SELECT id FROM spending_transactions WHERE id = ?');
  const findSemantic = db.prepare(`
    SELECT id FROM spending_transactions
    WHERE date = ?
      AND UPPER(TRIM(description)) = UPPER(TRIM(?))
      AND COALESCE(ROUND(deposit, 2), -99999999) = COALESCE(?, -99999999)
      AND ABS(COALESCE(ROUND(deduct, 2), 0)) = ABS(COALESCE(?, 0))
      AND balance IS NOT NULL
      AND ROUND(balance, 2) = ?
    LIMIT 1
  `);
  const insertTx = db.prepare(`
    INSERT INTO spending_transactions (
      id, year, month, date, description, deposit, deduct, balance, category, kind,
      sheet_row, source_file, import_time, content_hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      source_file = excluded.source_file,
      import_time = excluded.import_time,
      content_hash = excluded.content_hash
  `);
  const updateSemantic = db.prepare(`
    UPDATE spending_transactions
    SET source_file = ?, import_time = ?, content_hash = ?
    WHERE id = ?
  `);

  let insertedCount = 0;
  let updatedCount = 0;
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const row of staged) {
      const existingById = findById.get(row.id);
      if (existingById) {
        updatedCount++;
        insertTx.run(
          row.id,
          row.year,
          row.month,
          row.date,
          row.description,
          row.deposit,
          row.deduct,
          row.balance,
          row.category,
          row.kind,
          row.sheetRow,
          row.sourceFile,
          row.importTime,
          row.contentHash
        );
        continue;
      }

      const existingSemantic =
        row.balance !== null
          ? findSemantic.get(
              row.date,
              row.description,
              row.deposit !== null ? Number(row.deposit.toFixed(2)) : null,
              row.deduct !== null ? Number(row.deduct.toFixed(2)) : null,
              Number(row.balance.toFixed(2))
            )
          : null;

      if (existingSemantic) {
        updatedCount++;
        updateSemantic.run(row.sourceFile, row.importTime, row.contentHash, existingSemantic.id);
      } else {
        insertedCount++;
        insertTx.run(
          row.id,
          row.year,
          row.month,
          row.date,
          row.description,
          row.deposit,
          row.deduct,
          row.balance,
          row.category,
          row.kind,
          row.sheetRow,
          row.sourceFile,
          row.importTime,
          row.contentHash
        );
      }
    }
    const latestDate = staged.reduce((max, r) => (r.date > max ? r.date : max), '');
    const finishedAt = new Date().toISOString();
    const msg = `Imported ${insertedCount} new records (${updatedCount} existing matched, ${staged.length} total rows${latestDate ? `, latest ${latestDate}` : ''}) from ${sourceFilename}`;
    db.prepare(`
      INSERT INTO job_runs (id, job_name, status, source_signature, record_count, message, started_at, finished_at)
      VALUES (?, 'budget-xlsx-import', 'success', ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      contentHash,
      staged.length,
      msg,
      startedAt,
      finishedAt
    );
    db.exec('COMMIT;');

    return {
      status: 'synced',
      message: msg,
      sourceFilename,
      contentHash,
      insertedCount,
      updatedCount,
      retainedCount: staged.length,
      latestDate: latestDate || null,
      importedAt: finishedAt,
    };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

/**
 * Create a full versioned JSON backup in backups/ directory with integrity summary.
 */
export function createServerBackup(kind = 'manual') {
  const db = getDb();
  const nowIso = new Date().toISOString();
  const id = `backup-${nowIso.replace(/[:.]/g, '-')}`;
  const filePath = path.join(BACKUP_DIR, `${id}.json`);

  const clients = db.prepare('SELECT client_id, updated_at, updated_by, archive_version, state_json FROM clients').all();
  const months = db.prepare('SELECT * FROM admin_months ORDER BY month DESC').all();
  const spendingCount = db.prepare('SELECT COUNT(*) AS cnt FROM spending_transactions').get()?.cnt ?? 0;

  const payload = {
    schemaVersion: 2,
    format: 'budget-notifications-backup-v2',
    exportedAt: nowIso,
    kind,
    clients: Object.fromEntries(
      clients.map((c) => [
        c.client_id,
        {
          updatedAt: c.updated_at,
          updatedBy: c.updated_by,
          archiveVersion: c.archive_version,
          state: JSON.parse(c.state_json),
        },
      ])
    ),
    adminMonths: months.map((m) => ({
      month: m.month,
      monthlyBudgetFund: m.monthly_budget_fund,
      monthlyCashUsed: m.monthly_cash_used,
      copiedForwardFrom: m.copied_forward_from,
      deletedBillKeys: JSON.parse(m.deleted_keys_json),
      deletedBillNames: JSON.parse(m.deleted_names_json),
      historicalImport: Boolean(m.historical_import),
      bills: JSON.parse(m.bills_json),
      updatedAt: m.updated_at,
      updatedBy: m.updated_by,
    })),
    summary: {
      adminMonthCount: months.length,
      spendingRowCount: spendingCount,
    },
  };

  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(payload, null, 2), 'utf-8');
  fs.renameSync(tempPath, filePath);

  db.prepare(`
    INSERT INTO backups (id, created_at, kind, file_path, summary_json)
    VALUES (?, ?, ?, ?, ?)
  `).run(id, nowIso, kind, filePath, JSON.stringify(payload.summary));

  return { id, createdAt: nowIso, kind, filePath, summary: payload.summary };
}
