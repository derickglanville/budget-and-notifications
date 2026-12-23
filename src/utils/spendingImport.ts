import * as XLSX from 'xlsx';
import type { BankTransaction } from '../types/index.ts';
import { idbGet, idbSet } from './idb.ts';
import { classifyBankTransaction } from './spendingMath.ts';

const IDB_LOCAL_SPENDING_TX_KEY = 'spending_local_transactions_v1';
const IDB_LOCAL_SPENDING_LAST_IMPORT_KEY = 'spending_local_last_import_v1';

export interface ImportDateWarning {
  sheetRow: number;
  date: string;
  expectedAround: string;
  gapDays: number;
  description: string;
  amount: number | null;
  reason: string;
}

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
  warnings?: ImportDateWarning[];
}

export function classifyBankDescriptionClient(
  description: string,
  deposit: number | null,
  deduct: number | null
): { kind: BankTransaction['kind']; category: string } {
  return classifyBankTransaction(description, deposit, deduct);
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
  if (typeof val === 'number') return Number.isFinite(val) ? Math.round(val * 100) / 100 : null;
  const raw = String(val).trim();
  if (!raw) return null;
  const isParensNeg = /^\(.*\)$/.test(raw);
  const cleaned = raw.replace(/[$,()\s]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return null;
  const signed = isParensNeg && num > 0 ? -num : num;
  return Math.round(signed * 100) / 100;
}

function isExcelFormulaErrorClient(raw: string): boolean {
  return /^#(VALUE|REF|NAME|DIV\/0|NUM|N\/A|NULL|SPILL|CALC)!?\??$/i.test(raw.trim());
}

function isPureNumericLikeClient(val: unknown): boolean {
  if (typeof val === 'number') return Number.isFinite(val);
  const raw = String(val ?? '').trim();
  if (!raw) return false;
  const cleaned = raw.replace(/[$,()%\s]/g, '');
  if (!cleaned || !/[0-9]/.test(cleaned)) return false;
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(cleaned);
}

function isAlphabeticDescriptionTextClient(val: unknown): boolean {
  if (val === null || val === undefined) return false;
  if (typeof val === 'number' || typeof val === 'boolean' || val instanceof Date) return false;
  const raw = String(val).trim();
  if (!raw || isExcelFormulaErrorClient(raw) || isPureNumericLikeClient(raw)) return false;
  if (parseFlexibleDateClient(raw)) return false;
  return /[A-Za-z]{2,}/.test(raw);
}

function sanitizeCategoryNameClient(val: unknown): string {
  if (val === null || val === undefined || typeof val === 'number' || typeof val === 'boolean' || val instanceof Date) {
    return '';
  }
  const raw = String(val).trim();
  if (!raw || isExcelFormulaErrorClient(raw) || isPureNumericLikeClient(raw)) return '';
  if (parseFlexibleDateClient(raw)) return '';
  return /[A-Za-z]/.test(raw) ? raw : '';
}

interface DetectedBudgetLayout {
  headerIdx: number;
  dateCol: number;
  descCol: number;
  depositCol: number;
  deductCol: number;
  amountCol: number;
  balanceCol: number;
  categoryCol: number;
}

function detectBudgetSheetLayoutClient(rows: unknown[][]): DetectedBudgetLayout {
  const scanLimit = Math.min(rows.length, 40);
  let bestHeaderIdx = -1;
  let bestScore = -Infinity;
  let bestMap: Omit<DetectedBudgetLayout, 'headerIdx'> | null = null;

  const mapRowHeaders = (row: unknown[]): Omit<DetectedBudgetLayout, 'headerIdx'> => {
    const cells = row.map((c) => String(c ?? '').trim().toLowerCase());
    const findIdx = (re: RegExp, exclude = new Set<number>()) =>
      cells.findIndex((c, idx) => !exclude.has(idx) && Boolean(c) && re.test(c));

    const dateCol = findIdx(/^(trans(?:action)?\s*)?date$|^posted(?:\s*date)?$|\bdate\b/i);
    const used = new Set(dateCol >= 0 ? [dateCol] : []);
    const balanceCol = findIdx(/\bbal(?:ance)?\b/i, used);
    if (balanceCol >= 0) used.add(balanceCol);
    const depositCol = findIdx(/deposit|credit|\binflow\b/i, used);
    if (depositCol >= 0) used.add(depositCol);
    const deductCol = findIdx(/deduct|withdraw|debit|outflow|expense/i, used);
    if (deductCol >= 0) used.add(deductCol);
    const amountCol = findIdx(/^(?:amount|amt)$/i, used);
    if (amountCol >= 0) used.add(amountCol);
    const descCol = findIdx(
      /(?:desc|description|merchant|payee|vendor|memo|details?|narrative|particulars|transaction(?:\s+(?:name|details?))?)/i,
      used
    );
    if (descCol >= 0) used.add(descCol);
    const categoryCol = findIdx(/^cat(?:egor(?:y|ies))?$|\bcategory\b/i, used);

    return { dateCol, descCol, depositCol, deductCol, amountCol, balanceCol, categoryCol };
  };

  for (let h = 0; h < scanLimit; h++) {
    const row = rows[h];
    if (!Array.isArray(row) || row.length < 2) continue;
    const m = mapRowHeaders(row);
    const moneyColsCount =
      (m.depositCol >= 0 ? 1 : 0) +
      (m.deductCol >= 0 ? 1 : 0) +
      (m.amountCol >= 0 ? 1 : 0) +
      (m.balanceCol >= 0 ? 1 : 0);
    if (m.dateCol < 0 || (m.descCol < 0 && moneyColsCount === 0)) continue;

    let score = 20 + moneyColsCount * 10 + (m.descCol >= 0 ? 25 : 0) + (m.categoryCol >= 0 ? 5 : 0);
    let checked = 0;
    let dateHits = 0;
    let textDescHits = 0;
    let badNumericDescHits = 0;
    let moneyHits = 0;

    for (let rIdx = h + 1; rIdx < rows.length && checked < 15; rIdx++) {
      const dr = rows[rIdx];
      if (!Array.isArray(dr) || dr.every((v) => v === null || v === undefined || String(v).trim() === '')) continue;
      checked++;
      if (parseFlexibleDateClient(dr[m.dateCol])) dateHits++;
      if (m.descCol >= 0) {
        if (isAlphabeticDescriptionTextClient(dr[m.descCol])) textDescHits++;
        else if (isPureNumericLikeClient(dr[m.descCol])) badNumericDescHits++;
      }
      const hasMoney =
        (m.depositCol >= 0 && parseMoneyCellClient(dr[m.depositCol]) !== null) ||
        (m.deductCol >= 0 && parseMoneyCellClient(dr[m.deductCol]) !== null) ||
        (m.amountCol >= 0 && parseMoneyCellClient(dr[m.amountCol]) !== null) ||
        (m.balanceCol >= 0 && parseMoneyCellClient(dr[m.balanceCol]) !== null);
      if (hasMoney) moneyHits++;
    }

    score += dateHits * 8 + textDescHits * 10 + moneyHits * 4 - badNumericDescHits * 15;
    if (score > bestScore) {
      bestScore = score;
      bestHeaderIdx = h;
      bestMap = m;
    }
  }

  const cols: Omit<DetectedBudgetLayout, 'headerIdx'> = bestMap || {
    dateCol: -1,
    descCol: -1,
    depositCol: -1,
    deductCol: -1,
    amountCol: -1,
    balanceCol: -1,
    categoryCol: -1,
  };

  const sampleRows: unknown[][] = [];
  const sampleStart = bestHeaderIdx >= 0 ? bestHeaderIdx + 1 : 0;
  for (let i = sampleStart; i < rows.length && sampleRows.length < 40; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 2) continue;
    const hasDate =
      cols.dateCol >= 0
        ? Boolean(parseFlexibleDateClient(r[cols.dateCol]))
        : r.some((c) => Boolean(parseFlexibleDateClient(c)));
    const hasMoney = r.some(
      (c) => typeof c === 'number' || (typeof c === 'string' && parseMoneyCellClient(c) !== null)
    );
    if (hasDate && hasMoney) sampleRows.push(r);
  }

  if (sampleRows.length > 0) {
    const maxCols = Math.max(...sampleRows.map((r) => r.length));
    const dateHitsForCol = (col: number) =>
      col >= 0 ? sampleRows.filter((r) => Boolean(parseFlexibleDateClient(r[col]))).length : 0;
    if (cols.dateCol < 0 || dateHitsForCol(cols.dateCol) < Math.max(1, Math.floor(sampleRows.length * 0.3))) {
      let bestDateCol = -1;
      let bestDateHits = 0;
      for (let c = 0; c < maxCols; c++) {
        const hits = dateHitsForCol(c);
        if (hits > bestDateHits) {
          bestDateHits = hits;
          bestDateCol = c;
        }
      }
      if (bestDateCol >= 0) cols.dateCol = bestDateCol;
    }

    const descStatsForCol = (col: number) => {
      if (col < 0) return { nonEmpty: 0, textCount: 0, numericCount: 0, unique: 0, avgLen: 0 };
      let nonEmpty = 0;
      let textCount = 0;
      let numericCount = 0;
      let totalLen = 0;
      const uniq = new Set<string>();
      for (const r of sampleRows) {
        const v = r[col];
        if (v === null || v === undefined || String(v).trim() === '') continue;
        nonEmpty++;
        if (isAlphabeticDescriptionTextClient(v)) {
          const s = String(v).trim();
          textCount++;
          totalLen += s.length;
          uniq.add(s.toUpperCase());
        } else if (isPureNumericLikeClient(v) || parseFlexibleDateClient(v)) {
          numericCount++;
        }
      }
      return {
        nonEmpty,
        textCount,
        numericCount,
        unique: uniq.size,
        avgLen: textCount > 0 ? totalLen / textCount : 0,
      };
    };

    const currentDescStats = descStatsForCol(cols.descCol);
    const currentDescIsBad =
      cols.descCol < 0 ||
      currentDescStats.textCount === 0 ||
      currentDescStats.textCount < currentDescStats.numericCount ||
      currentDescStats.textCount < Math.ceil(currentDescStats.nonEmpty * 0.4);

    if (currentDescIsBad) {
      const reserved = new Set(
        [cols.dateCol, cols.depositCol, cols.deductCol, cols.amountCol, cols.balanceCol].filter((c) => c >= 0)
      );
      let bestCol = -1;
      let bestTextScore = -1;
      for (let c = 0; c < maxCols; c++) {
        if (reserved.has(c)) continue;
        const st = descStatsForCol(c);
        if (st.textCount === 0 || st.textCount < st.numericCount) continue;
        const score = st.textCount * 10 + st.unique * 3 + Math.min(st.avgLen, 30);
        if (score > bestTextScore) {
          bestTextScore = score;
          bestCol = c;
        }
      }
      if (bestCol >= 0) {
        cols.descCol = bestCol;
        if (cols.categoryCol === bestCol) cols.categoryCol = -1;
      }
    }

    const usedCols = new Set(
      [cols.dateCol, cols.descCol, cols.depositCol, cols.deductCol, cols.amountCol, cols.balanceCol].filter((c) => c >= 0)
    );
    if (cols.categoryCol >= 0) {
      if (usedCols.has(cols.categoryCol)) {
        cols.categoryCol = -1;
      } else {
        let nonEmptyCat = 0;
        let validCat = 0;
        for (const r of sampleRows) {
          const v = r[cols.categoryCol];
          if (v === null || v === undefined || String(v).trim() === '') continue;
          nonEmptyCat++;
          if (sanitizeCategoryNameClient(v)) validCat++;
        }
        if (nonEmptyCat > 0 && validCat < Math.ceil(nonEmptyCat * 0.5)) {
          cols.categoryCol = -1;
        }
      }
    }
  }

  return { headerIdx: bestHeaderIdx, ...cols };
}

function normalizeClientDescForMatch(desc: string): string {
  return String(desc || '')
    .toUpperCase()
    .replace(/\s+#\s*0\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeClientTxKey(t: Pick<BankTransaction, 'date' | 'description' | 'deposit' | 'deduct' | 'balance'>, _rowNum: number): string {
  const dep = t.deposit !== null && t.deposit !== undefined ? Number(t.deposit).toFixed(2) : '';
  const ded = t.deduct !== null && t.deduct !== undefined ? Math.abs(Number(t.deduct)).toFixed(2) : '';
  return `local:${t.date}|${normalizeClientDescForMatch(t.description)}|${dep}|${ded}`;
}

function parseIsoUtcMsClient(iso: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function daysBetweenIsoClient(laterIso: string, earlierIso: string): number {
  const a = parseIsoUtcMsClient(laterIso);
  const b = parseIsoUtcMsClient(earlierIso);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((a - b) / 86400000);
}

export function detectRowOrderDateAnomaliesClient(
  staged: BankTransaction[],
  todayISO = new Date().toISOString().slice(0, 10)
): ImportDateWarning[] {
  if (!Array.isArray(staged) || staged.length === 0) return [];
  const GAP_DAYS = 14;
  const warnings: ImportDateWarning[] = [];
  const flaggedIdx = new Set<number>();

  const pushWarning = (idx: number, expectedAround: string, gapDays: number, detailPrefix: string) => {
    if (flaggedIdx.has(idx)) return;
    flaggedIdx.add(idx);
    const r = staged[idx];
    const amt = r.deposit !== null && r.deposit !== undefined ? r.deposit : r.deduct;
    const amtText =
      amt !== null && amt !== undefined ? ` (${amt < 0 ? '-' : '+'}$${Math.abs(Number(amt)).toFixed(2)})` : '';
    warnings.push({
      sheetRow: r.sheetRow ?? idx + 1,
      date: r.date,
      expectedAround,
      gapDays: Math.abs(gapDays),
      description: r.description,
      amount: amt ?? null,
      reason: `Row ${r.sheetRow ?? idx + 1} date ${r.date} ${detailPrefix} "${r.description}"${amtText} — check for a month/year typo.`,
    });
  };

  for (let i = 0; i < staged.length; i++) {
    const futureDays = daysBetweenIsoClient(staged[i].date, todayISO);
    if (futureDays > GAP_DAYS) {
      pushWarning(i, todayISO, futureDays, `is ${futureDays} days in the future (after ${todayISO}) for`);
    }
  }
  if (staged.length < 2) return warnings;

  for (let i = 1; i < staged.length; i++) {
    const prev = staged[i - 1];
    const cur = staged[i];
    if (prev.balance !== null && prev.balance !== undefined && cur.balance !== null && cur.balance !== undefined) {
      const dep = prev.deposit !== null && prev.deposit !== undefined ? Number(prev.deposit) : 0;
      const ded = prev.deduct !== null && prev.deduct !== undefined ? -Math.abs(Number(prev.deduct)) : 0;
      const net = dep + ded;
      if (Math.abs((Number(cur.balance) + net) - Number(prev.balance)) <= 0.02) {
        const backwardGap = daysBetweenIsoClient(cur.date, prev.date);
        if (backwardGap > GAP_DAYS) {
          pushWarning(
            i - 1,
            cur.date,
            backwardGap,
            `is ${backwardGap} days older than row below (${cur.date}) even though running balance continues from it for`
          );
        }
      }
    }
  }

  let descVotes = 0;
  let ascVotes = 0;
  for (let i = 1; i < staged.length && descVotes + ascVotes < 80; i++) {
    if (staged[i - 1].date > staged[i].date) descVotes++;
    else if (staged[i - 1].date < staged[i].date) ascVotes++;
  }
  const isDesc = descVotes >= ascVotes;

  if (!flaggedIdx.has(0)) {
    const first = staged[0].date;
    const second = staged[1].date;
    const third = staged.length >= 3 ? staged[2].date : second;
    if (isDesc) {
      const gap = daysBetweenIsoClient(second, first);
      const nextConsistent = staged.length < 3 || daysBetweenIsoClient(second, third) >= -GAP_DAYS;
      if (gap > GAP_DAYS && nextConsistent) {
        pushWarning(0, second, gap, `is ${gap} days older than row below (${second}) in newest-first order for`);
      }
    } else {
      const gap = daysBetweenIsoClient(first, second);
      const nextConsistent = staged.length < 3 || daysBetweenIsoClient(third, second) >= -GAP_DAYS;
      if (gap > GAP_DAYS && nextConsistent) {
        pushWarning(0, second, gap, `is ${gap} days newer than row below (${second}) in oldest-first order for`);
      }
    }
  }

  let anchorIdx = flaggedIdx.has(0) ? 1 : 0;
  for (let i = anchorIdx + 1; i < staged.length; i++) {
    if (flaggedIdx.has(i)) continue;
    const anchor = staged[anchorIdx].date;
    const cur = staged[i].date;
    const next = i + 1 < staged.length ? staged[i + 1].date : null;
    if (isDesc) {
      const jumpForward = daysBetweenIsoClient(cur, anchor);
      if (jumpForward > GAP_DAYS && (!next || daysBetweenIsoClient(next, anchor) <= GAP_DAYS)) {
        pushWarning(i, anchor, jumpForward, `jumps ${jumpForward} days ahead of row above (${anchor}) for`);
        continue;
      }
      if (next) {
        const dipBehindNext = daysBetweenIsoClient(next, cur);
        if (dipBehindNext > GAP_DAYS && daysBetweenIsoClient(anchor, next) >= -GAP_DAYS) {
          pushWarning(i, next, dipBehindNext, `drops ${dipBehindNext} days earlier than adjacent ${next} for`);
          continue;
        }
      }
    } else {
      const jumpBackward = daysBetweenIsoClient(anchor, cur);
      if (jumpBackward > GAP_DAYS && (!next || daysBetweenIsoClient(anchor, next) <= GAP_DAYS)) {
        pushWarning(i, anchor, jumpBackward, `jumps ${jumpBackward} days older than row above (${anchor}) for`);
        continue;
      }
      if (next) {
        const spikeAheadNext = daysBetweenIsoClient(cur, next);
        if (spikeAheadNext > GAP_DAYS && daysBetweenIsoClient(next, anchor) >= -GAP_DAYS) {
          pushWarning(i, next, spikeAheadNext, `jumps ${spikeAheadNext} days newer than adjacent ${next} for`);
          continue;
        }
      }
    }
    anchorIdx = i;
  }

  return warnings;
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

  const warnings = detectRowOrderDateAnomaliesClient(staged);
  const warningSuffix =
    warnings.length === 0
      ? ''
      : warnings.length === 1
      ? ` — Warning: ${warnings[0].reason}`
      : ` — ${warnings.length} row-order date warnings (first: ${warnings[0].reason})`;
  const latestDate = staged.reduce((m, r) => (r.date > m ? r.date : m), '');
  const message = `Loaded ${insertedCount} new records (${updatedCount} existing matched, ${staged.length} total rows${latestDate ? `, latest ${latestDate}` : ''}) from ${sourceFilename} into browser storage.${warningSuffix}`;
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
    warnings,
  };
}

export async function getLocalBrowserSpendingData(month: string, scope: 'month' | '12m' | 'all') {
  const all = (await idbGet<BankTransaction[]>(IDB_LOCAL_SPENDING_TX_KEY)) || [];
  const lastImport = (await idbGet<{ job_name: string; finished_at: string; message: string; source_signature: string; record_count: number }>(IDB_LOCAL_SPENDING_LAST_IMPORT_KEY)) || null;
  const transactions =
    scope === 'month' && month ? all.filter((t) => (t.date || '').startsWith(month)) : all;
  return { transactions, lastImport };
}

export async function saveLocalBrowserSpendingTransactions(rows: BankTransaction[]) {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const existing = (await idbGet<BankTransaction[]>(IDB_LOCAL_SPENDING_TX_KEY)) || [];
  const merged = new Map<string, BankTransaction>();
  for (const r of existing) {
    if (r.id) merged.set(r.id, r);
  }
  for (const r of rows) {
    if (r.id) merged.set(r.id, r);
  }
  const sorted = Array.from(merged.values()).sort(
    (a, b) => (b.date || '').localeCompare(a.date || '') || Number(a.sheetRow || 0) - Number(b.sheetRow || 0)
  );
  await idbSet(IDB_LOCAL_SPENDING_TX_KEY, sorted);
}

export async function parseAndStoreBudgetXlsxLocally(base64: string, sourceFilename: string): Promise<LocalImportOutcome> {
  const wb = XLSX.read(base64, { type: 'base64', cellDates: false });
  const scoreWorksheet = (name: string) => {
    const sheetRows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[name], { header: 1, defval: null });
    const layout = detectBudgetSheetLayoutClient(sheetRows);
    const usable =
      layout.dateCol >= 0 &&
      layout.descCol >= 0 &&
      (layout.depositCol >= 0 || layout.deductCol >= 0 || layout.amountCol >= 0);
    return { name, sheetRows, layout, usable };
  };

  let chosen: ReturnType<typeof scoreWorksheet> | null = null;
  const wfName = wb.SheetNames.find((n) => /wells\s*fargo/i.test(n));
  if (wfName) {
    const candidate = scoreWorksheet(wfName);
    if (candidate.usable) chosen = candidate;
  }
  if (!chosen) {
    for (const n of wb.SheetNames) {
      const candidate = scoreWorksheet(n);
      if (candidate.usable) {
        chosen = candidate;
        break;
      }
    }
  }
  if (!chosen) {
    throw new Error(`No valid "Wells Fargo" or Date/Description transaction worksheet found in ${sourceFilename}.`);
  }

  const rows = chosen.sheetRows;
  const { headerIdx, dateCol, descCol, depositCol, deductCol, amountCol, balanceCol, categoryCol } = chosen.layout;
  const staged: BankTransaction[] = [];
  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
  let alphabeticDescRows = 0;

  for (let i = startRow; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 2) continue;
    const dateISO = parseFlexibleDateClient(r[dateCol]);
    if (!dateISO) continue;
    const rawDescCell = r[descCol];
    const description = String(rawDescCell ?? '').trim();
    if (!description || isExcelFormulaErrorClient(description)) continue;
    if (isPureNumericLikeClient(rawDescCell) && parseFlexibleDateClient(rawDescCell) === dateISO) continue;
    if (isAlphabeticDescriptionTextClient(description)) alphabeticDescRows++;

    let deposit = depositCol >= 0 ? parseMoneyCellClient(r[depositCol]) : null;
    const deductRaw = deductCol >= 0 ? parseMoneyCellClient(r[deductCol]) : null;
    let deduct = deductRaw !== null ? (deductRaw > 0 ? -deductRaw : deductRaw) : null;
    if (deposit === null && deduct === null && amountCol >= 0) {
      const singleAmt = parseMoneyCellClient(r[amountCol]);
      if (singleAmt !== null) {
        if (singleAmt >= 0) deposit = singleAmt;
        else deduct = singleAmt;
      }
    }
    const balance = balanceCol >= 0 ? parseMoneyCellClient(r[balanceCol]) : null;
    const cls = classifyBankDescriptionClient(description, deposit, deduct);
    const rawCat = categoryCol >= 0 ? sanitizeCategoryNameClient(r[categoryCol]) : '';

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

  if (staged.length === 0 || alphabeticDescRows === 0) {
    throw new Error(`No valid Wells Fargo transaction rows with text descriptions found in "${sourceFilename}".`);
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
