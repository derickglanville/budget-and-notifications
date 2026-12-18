import * as XLSX from 'xlsx';
import type { BankTransaction } from '../types/index.ts';
import { idbGet, idbSet } from './idb.ts';

const IDB_LOCAL_SPENDING_TX_KEY = 'spending_local_transactions_v1';
const IDB_LOCAL_SPENDING_LAST_IMPORT_KEY = 'spending_local_last_import_v1';

export interface LocalImportOutcome {
  status: 'synced' | 'already_processed';
  message: string;
  sourceFilename: string;
  insertedCount: number;
  updatedCount: number;
  retainedCount: number;
  latestDate: string | null;
  importedAt: string;
  localFallback?: boolean;
}

export function classifyBankDescriptionClient(
  description: string,
  deposit: number | null,
  deduct: number | null
): { kind: BankTransaction['kind']; category: string } {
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
    if (isInflow) return { kind: 'other', category: 'Deposit / other' };
    if (desc.includes('PATRICK') || desc.includes('DERICK') || desc.includes('THEODORE') || desc.includes('GLANVILLE')) {
      return { kind: 'transfer', category: 'Own-account transfer' };
    }
    return { kind: 'spending', category: 'Zelle' };
  }
  if (isInflow && !isOutflow) return { kind: 'other', category: 'Deposit / other' };
  if (
    desc.includes('WHOLEFDS') ||
    desc.includes('SHOPRITE') ||
    desc.includes('ACME') ||
    desc.includes('STOP & SHOP') ||
    desc.includes('COSTCO') ||
    desc.includes('BJ')
  ) {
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
  if (isOutflow) return { kind: 'spending', category: 'Other / review' };
  return { kind: 'other', category: 'Deposit / other' };
}

function parseFlexibleDateClient(val: unknown): string {
  if (!val && val !== 0) return '';
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, '0');
    const d = String(val.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof val === 'number' && Number.isFinite(val)) {
    const xlsxAny = XLSX as unknown as { SSF?: { parse_date_code?: (n: number) => { y: number; m: number; d: number } }; default?: { SSF?: { parse_date_code?: (n: number) => { y: number; m: number; d: number } } } };
    const parsed = (xlsxAny.SSF || xlsxAny.default?.SSF)?.parse_date_code?.(val);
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

function parseMoneyCellClient(val: unknown): number | null {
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

function makeClientTxKey(t: Pick<BankTransaction, 'date' | 'description' | 'deposit' | 'deduct' | 'balance'>, rowNum: number): string {
  const dep = t.deposit !== null && t.deposit !== undefined ? Number(t.deposit).toFixed(2) : '';
  const ded = t.deduct !== null && t.deduct !== undefined ? Math.abs(Number(t.deduct)).toFixed(2) : '';
  const bal = t.balance !== null && t.balance !== undefined ? Number(t.balance).toFixed(2) : `row:${rowNum}`;
  return `local:${t.date}|${t.description.trim().toUpperCase()}|${dep}|${ded}|${bal}`;
}

async function mergeAndPersistLocalTransactions(
  staged: BankTransaction[],
  sourceFilename: string
): Promise<LocalImportOutcome> {
  const existing = (await idbGet<BankTransaction[]>(IDB_LOCAL_SPENDING_TX_KEY)) || [];
  const bySemantic = new Map<string, BankTransaction>();
  for (const t of existing) {
    const k = makeClientTxKey(t, t.sheetRow || 0);
    bySemantic.set(k, t);
  }

  let insertedCount = 0;
  let updatedCount = 0;
  const importedAt = new Date().toISOString();

  for (const row of staged) {
    const k = makeClientTxKey(row, row.sheetRow || 0);
    const prev = bySemantic.get(k);
    if (prev) {
      updatedCount++;
      bySemantic.set(k, {
        ...row,
        id: prev.id,
        overrideCategory: prev.overrideCategory,
        category: prev.overrideCategory || row.category,
        sourceFile: sourceFilename,
        importTime: importedAt,
      });
    } else {
      insertedCount++;
      bySemantic.set(k, { ...row, id: k, sourceFile: sourceFilename, importTime: importedAt });
    }
  }

  const merged = Array.from(bySemantic.values()).sort((a, b) => b.date.localeCompare(a.date));
  await idbSet(IDB_LOCAL_SPENDING_TX_KEY, merged);

  const latestDate = staged.reduce((m, r) => (r.date > m ? r.date : m), '');
  const message = `Loaded ${insertedCount} new records (${updatedCount} existing matched, ${staged.length} total rows${latestDate ? `, latest ${latestDate}` : ''}) from ${sourceFilename} into browser storage.`;
  await idbSet(IDB_LOCAL_SPENDING_LAST_IMPORT_KEY, {
    job_name: sourceFilename.toLowerCase().endsWith('.csv') ? 'checking-csv-import' : 'budget-xlsx-import',
    finished_at: importedAt,
    message,
    source_signature: sourceFilename,
    record_count: staged.length,
  });

  return {
    status: insertedCount === 0 && updatedCount > 0 ? 'already_processed' : 'synced',
    message,
    sourceFilename,
    insertedCount,
    updatedCount,
    retainedCount: staged.length,
    latestDate: latestDate || null,
    importedAt,
    localFallback: true,
  };
}

export async function getLocalBrowserSpendingData(month: string, scope: 'month' | '12m' | 'all') {
  const all = (await idbGet<BankTransaction[]>(IDB_LOCAL_SPENDING_TX_KEY)) || [];
  const lastImport = (await idbGet<{ job_name: string; finished_at: string; message: string; source_signature: string; record_count: number }>(IDB_LOCAL_SPENDING_LAST_IMPORT_KEY)) || null;
  const transactions =
    scope === 'month' && month ? all.filter((t) => (t.date || '').startsWith(month)) : all;
  return { transactions, lastImport };
}

export async function parseAndStoreBudgetXlsxLocally(base64: string, sourceFilename: string): Promise<LocalImportOutcome> {
  const wb = XLSX.read(base64, { type: 'base64', cellDates: false });
  const findHeaderRow = (sheetRows: unknown[][]) =>
    sheetRows.findIndex(
      (r) =>
        Array.isArray(r) &&
        r.some((c) => /date/i.test(String(c || ''))) &&
        r.some((c) => /desc/i.test(String(c || '')))
    );

  let wsName = wb.SheetNames.find((n) => /wells\s*fargo/i.test(n));
  if (!wsName) {
    wsName = wb.SheetNames.find((n) => {
      const sheetRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[n], { header: 1, defval: null });
      return findHeaderRow(sheetRows.slice(0, 20)) >= 0;
    });
  }
  if (!wsName) {
    throw new Error(`No "Wells Fargo" or Date/Description transaction worksheet found in ${sourceFilename}.`);
  }

  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wsName], { header: 1, defval: null });
  let headerIdx = findHeaderRow(rows);
  if (headerIdx < 0) headerIdx = 0;

  const headerCells = Array.isArray(rows[headerIdx]) ? rows[headerIdx].map((c) => String(c || '').trim().toLowerCase()) : [];
  const findCol = (re: RegExp, fallback: number) => {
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

  const staged: BankTransaction[] = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 2) continue;
    const dateISO = parseFlexibleDateClient(r[dateCol]);
    if (!dateISO) continue;
    const description = String(r[descCol] || '').trim();
    if (!description) continue;

    let deposit = parseMoneyCellClient(r[depositCol]);
    const deductRaw = parseMoneyCellClient(r[deductCol]);
    let deduct = deductRaw !== null ? (deductRaw > 0 ? -deductRaw : deductRaw) : null;
    if (deposit === null && deduct === null && amountCol >= 0) {
      const singleAmt = parseMoneyCellClient(r[amountCol]);
      if (singleAmt !== null) {
        if (singleAmt >= 0) deposit = singleAmt;
        else deduct = singleAmt;
      }
    }
    const balance = parseMoneyCellClient(r[balanceCol]);
    const cls = classifyBankDescriptionClient(description, deposit, deduct);
    const rawCat = String(r[categoryCol] || '').trim();

    staged.push({
      id: '',
      date: dateISO,
      description,
      deposit,
      deduct,
      balance,
      category: rawCat || cls.category,
      kind: cls.kind,
      sheetRow: i + 1,
      sourceFile: sourceFilename,
    });
  }

  if (staged.length === 0) {
    throw new Error(`No valid Wells Fargo transaction rows found in "${sourceFilename}".`);
  }
  return mergeAndPersistLocalTransactions(staged, sourceFilename);
}

export async function parseAndStoreCheckingCsvLocally(csvText: string, sourceFilename: string): Promise<LocalImportOutcome> {
  const lines = csvText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 0) throw new Error('CSV file is empty.');

  const parseCsvLine = (line: string) => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQuotes = !inQuotes;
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
  const startIdx = firstCols.some((c) => c.includes('date') || c.includes('amount') || c.includes('description')) ? 1 : 0;

  const staged: BankTransaction[] = [];
  for (let i = startIdx; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i]);
    if (cols.length < 3) continue;
    const dateISO = parseFlexibleDateClient(cols[0]);
    if (!dateISO) continue;
    let description = '';
    let deposit: number | null = null;
    let deduct: number | null = null;
    let balance: number | null = null;

    const secondIsNum = parseMoneyCellClient(cols[1]) !== null || /^[-+$(\d,.\s)]+$/.test(String(cols[1] || ''));
    if (cols.length >= 4 && (cols[2] === '*' || cols[2] === '' || secondIsNum)) {
      const amt = parseMoneyCellClient(cols[1]);
      description = cols[4] || cols[3] || '';
      if (amt !== null) {
        if (amt >= 0) deposit = amt;
        else deduct = amt;
      }
      const maybeBal = cols.length >= 6 ? parseMoneyCellClient(cols[5]) : null;
      if (maybeBal !== null) balance = maybeBal;
    } else {
      description = cols[1] || '';
      const amt1 = parseMoneyCellClient(cols[2]);
      const amt2 = parseMoneyCellClient(cols[3]);
      const b = parseMoneyCellClient(cols[4]);
      if (amt1 !== null) {
        if (amt1 < 0) deduct = amt1;
        else deposit = amt1;
      }
      if (amt2 !== null) deduct = amt2 > 0 ? -amt2 : amt2;
      if (b !== null) balance = b;
    }

    if (!description || /\bPENDING\b/i.test(description)) continue;
    const cls = classifyBankDescriptionClient(description, deposit, deduct);
    staged.push({
      id: '',
      date: dateISO,
      description,
      deposit,
      deduct,
      balance,
      category: cls.category,
      kind: cls.kind,
      sheetRow: i + 1,
      sourceFile: sourceFilename,
    });
  }

  if (staged.length === 0) throw new Error('CSV header mismatch or no posted/approved rows found.');
  return mergeAndPersistLocalTransactions(staged, sourceFilename);
}
