import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import { getDb, BACKUP_DIR } from './db.mjs';
import { computeTransactionId } from './seed.mjs';

const xlsxLib = XLSX.default || XLSX;
const SPENDING_RULES = JSON.parse(
  fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'utils', 'spendingRules.json'), 'utf8')
);

export function classifyBankTransaction(description, deposit, deduct) {
  const desc = String(description || '').toUpperCase();
  const isOutflow = deduct !== null && deduct !== undefined && Number(deduct) < 0;
  const isInflow = deposit !== null && deposit !== undefined && Number(deposit) > 0;

  if (SPENDING_RULES.transferKeywords.some((kw) => desc.includes(kw))) {
    return { kind: 'transfer', category: 'Own-account transfer' };
  }
  if (SPENDING_RULES.debtKeywords.some((kw) => desc.includes(kw))) {
    return { kind: 'debt', category: 'Credit-card and loan payments' };
  }
  if (SPENDING_RULES.socialSecurityKeywords.some((kw) => desc.includes(kw))) {
    return { kind: 'other', category: 'Social Security Payment' };
  }
  if (desc.includes('ZELLE')) {
    // Section 8: Zelle classified by actual direction/purpose rather than assuming purchase
    if (isInflow && !isOutflow) {
      return { kind: 'other', category: 'Deposit / other' };
    }
    if (SPENDING_RULES.familyZelleKeywords.some((kw) => desc.includes(kw))) {
      return { kind: 'transfer', category: 'Own-account transfer' };
    }
    return { kind: 'spending', category: 'Zelle' };
  }
  if (isInflow && !isOutflow) {
    return { kind: 'other', category: 'Deposit / other' };
  }
  if (isOutflow) {
    for (const rule of SPENDING_RULES.rules) {
      if (rule.keywords.some((kw) => desc.includes(kw))) {
        return { kind: rule.kind, category: rule.category };
      }
    }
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

const OUT_OF_ORDER_GAP_DAYS = 14;

function parseIsoUtcMs(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function daysBetweenIso(laterIso, earlierIso) {
  const a = parseIsoUtcMs(laterIso);
  const b = parseIsoUtcMs(earlierIso);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.round((a - b) / 86400000);
}

/**
 * Detect rows whose parsed date violates the surrounding chronological row order
 * (e.g. a "2/23/2026" typo immediately above "12/23/2026" rows) or jumps > 14 days
 * into the future relative to today.
 */
export function detectRowOrderDateAnomalies(staged, todayISO = new Date().toISOString().slice(0, 10)) {
  if (!Array.isArray(staged) || staged.length === 0) return [];
  const warnings = [];
  const flaggedIdx = new Set();

  const pushWarning = (idx, expectedAround, gapDays, detailPrefix) => {
    if (flaggedIdx.has(idx)) return;
    flaggedIdx.add(idx);
    const r = staged[idx];
    const amt = r.deposit !== null && r.deposit !== undefined ? r.deposit : r.deduct;
    const amtText = amt !== null && amt !== undefined ? ` (${amt < 0 ? '-' : '+'}$${Math.abs(Number(amt)).toFixed(2)})` : '';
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
    const futureDays = daysBetweenIso(staged[i].date, todayISO);
    if (futureDays > OUT_OF_ORDER_GAP_DAYS) {
      pushWarning(i, todayISO, futureDays, `is ${futureDays} days in the future (after ${todayISO}) for`);
    }
  }

  if (staged.length < 2) return warnings;

  // Balance continuity check: if row[i-1] balance === row[i] balance + net(row[i-1]),
  // then row[i-1] occurred chronologically AFTER row[i], so row[i-1].date must not be > 14 days older.
  for (let i = 1; i < staged.length; i++) {
    const prev = staged[i - 1];
    const cur = staged[i];
    if (prev.balance !== null && prev.balance !== undefined && cur.balance !== null && cur.balance !== undefined) {
      const dep = prev.deposit !== null && prev.deposit !== undefined ? Number(prev.deposit) : 0;
      const ded = prev.deduct !== null && prev.deduct !== undefined ? -Math.abs(Number(prev.deduct)) : 0;
      const net = dep + ded;
      if (Math.abs((Number(cur.balance) + net) - Number(prev.balance)) <= 0.02) {
        const backwardGap = daysBetweenIso(cur.date, prev.date);
        if (backwardGap > OUT_OF_ORDER_GAP_DAYS) {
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

  // Check top row outlier (e.g. Row 4 = 2/23/2026 while Rows 5+ = 12/23/2026)
  if (!flaggedIdx.has(0) && staged.length >= 2) {
    const first = staged[0].date;
    const second = staged[1].date;
    const third = staged.length >= 3 ? staged[2].date : second;
    if (isDesc) {
      const gap = daysBetweenIso(second, first);
      const nextConsistent = staged.length < 3 || daysBetweenIso(second, third) >= -OUT_OF_ORDER_GAP_DAYS;
      if (gap > OUT_OF_ORDER_GAP_DAYS && nextConsistent) {
        pushWarning(
          0,
          second,
          gap,
          `is ${gap} days older than row below (${second}) in newest-first order for`
        );
      }
    } else {
      const gap = daysBetweenIso(first, second);
      const nextConsistent = staged.length < 3 || daysBetweenIso(third, second) >= -OUT_OF_ORDER_GAP_DAYS;
      if (gap > OUT_OF_ORDER_GAP_DAYS && nextConsistent) {
        pushWarning(
          0,
          second,
          gap,
          `is ${gap} days newer than row below (${second}) in oldest-first order for`
        );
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
      const jumpForward = daysBetweenIso(cur, anchor);
      if (jumpForward > OUT_OF_ORDER_GAP_DAYS && (!next || daysBetweenIso(next, anchor) <= OUT_OF_ORDER_GAP_DAYS)) {
        pushWarning(
          i,
          anchor,
          jumpForward,
          `jumps ${jumpForward} days ahead of row above (${anchor}) for`
        );
        continue;
      }
      if (next) {
        const dipBehindNext = daysBetweenIso(next, cur);
        const anchorToNextOk = daysBetweenIso(anchor, next) >= -OUT_OF_ORDER_GAP_DAYS;
        if (dipBehindNext > OUT_OF_ORDER_GAP_DAYS && anchorToNextOk) {
          pushWarning(
            i,
            next,
            dipBehindNext,
            `drops ${dipBehindNext} days earlier than adjacent ${next} for`
          );
          continue;
        }
      }
    } else {
      const jumpBackward = daysBetweenIso(anchor, cur);
      if (jumpBackward > OUT_OF_ORDER_GAP_DAYS && (!next || daysBetweenIso(anchor, next) <= OUT_OF_ORDER_GAP_DAYS)) {
        pushWarning(
          i,
          anchor,
          jumpBackward,
          `jumps ${jumpBackward} days older than row above (${anchor}) for`
        );
        continue;
      }
      if (next) {
        const spikeAheadNext = daysBetweenIso(cur, next);
        const anchorToNextOk = daysBetweenIso(next, anchor) >= -OUT_OF_ORDER_GAP_DAYS;
        if (spikeAheadNext > OUT_OF_ORDER_GAP_DAYS && anchorToNextOk) {
          pushWarning(
            i,
            next,
            spikeAheadNext,
            `jumps ${spikeAheadNext} days newer than adjacent ${next} for`
          );
          continue;
        }
      }
    }

    anchorIdx = i;
  }

  return warnings;
}

function formatDateWarningsSuffix(warnings) {
  if (!warnings || warnings.length === 0) return '';
  if (warnings.length === 1) return ` — Warning: ${warnings[0].reason}`;
  return ` — ${warnings.length} row-order date warnings (first: ${warnings[0].reason})`;
}

function parseMoneyCell(val) {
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

function isExcelFormulaError(raw) {
  return /^#(VALUE|REF|NAME|DIV\/0|NUM|N\/A|NULL|SPILL|CALC)!?\??$/i.test(String(raw || '').trim());
}

function isPureNumericLike(val) {
  if (typeof val === 'number') return Number.isFinite(val);
  const raw = String(val ?? '').trim();
  if (!raw) return false;
  const cleaned = raw.replace(/[$,()%\s]/g, '');
  if (!cleaned || !/[0-9]/.test(cleaned)) return false;
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(cleaned);
}

function isAlphabeticDescriptionText(val) {
  if (val === null || val === undefined) return false;
  if (typeof val === 'number' || typeof val === 'boolean' || val instanceof Date) return false;
  const raw = String(val).trim();
  if (!raw || isExcelFormulaError(raw) || isPureNumericLike(raw)) return false;
  if (parseFlexibleDate(raw)) return false;
  return /[A-Za-z]{2,}/.test(raw);
}

function sanitizeCategoryName(val) {
  if (val === null || val === undefined || typeof val === 'number' || typeof val === 'boolean' || val instanceof Date) {
    return '';
  }
  const raw = String(val).trim();
  if (!raw || isExcelFormulaError(raw) || isPureNumericLike(raw)) return '';
  if (parseFlexibleDate(raw)) return '';
  return /[A-Za-z]/.test(raw) ? raw : '';
}

function detectBudgetSheetLayout(rows) {
  const scanLimit = Math.min(rows.length, 40);
  let bestHeaderIdx = -1;
  let bestScore = -Infinity;
  let bestMap = null;

  const mapRowHeaders = (row) => {
    const cells = row.map((c) => String(c ?? '').trim().toLowerCase());
    const findIdx = (re, excludeIdxSet = new Set()) =>
      cells.findIndex((c, idx) => !excludeIdxSet.has(idx) && c && re.test(c));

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
      if (parseFlexibleDate(dr[m.dateCol])) dateHits++;
      if (m.descCol >= 0) {
        if (isAlphabeticDescriptionText(dr[m.descCol])) textDescHits++;
        else if (isPureNumericLike(dr[m.descCol])) badNumericDescHits++;
      }
      const hasMoney =
        (m.depositCol >= 0 && parseMoneyCell(dr[m.depositCol]) !== null) ||
        (m.deductCol >= 0 && parseMoneyCell(dr[m.deductCol]) !== null) ||
        (m.amountCol >= 0 && parseMoneyCell(dr[m.amountCol]) !== null) ||
        (m.balanceCol >= 0 && parseMoneyCell(dr[m.balanceCol]) !== null);
      if (hasMoney) moneyHits++;
    }

    score += dateHits * 8 + textDescHits * 10 + moneyHits * 4 - badNumericDescHits * 15;
    if (score > bestScore) {
      bestScore = score;
      bestHeaderIdx = h;
      bestMap = m;
    }
  }

  let headerIdx = bestHeaderIdx;
  let cols = bestMap || {
    dateCol: -1,
    descCol: -1,
    depositCol: -1,
    deductCol: -1,
    amountCol: -1,
    balanceCol: -1,
    categoryCol: -1,
  };

  // Sample actual transaction-like rows for verification & column inference
  const sampleRows = [];
  const sampleStart = headerIdx >= 0 ? headerIdx + 1 : 0;
  for (let i = sampleStart; i < rows.length && sampleRows.length < 40; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 2) continue;
    const hasDate = cols.dateCol >= 0 ? Boolean(parseFlexibleDate(r[cols.dateCol])) : r.some((c) => Boolean(parseFlexibleDate(c)));
    const hasMoney = r.some((c) => typeof c === 'number' || (typeof c === 'string' && parseMoneyCell(c) !== null));
    if (hasDate && hasMoney) sampleRows.push(r);
  }

  if (sampleRows.length > 0) {
    const maxCols = Math.max(...sampleRows.map((r) => r.length));

    // Verify or infer dateCol
    const dateHitsForCol = (col) =>
      col >= 0 ? sampleRows.filter((r) => Boolean(parseFlexibleDate(r[col]))).length : 0;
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

    // Verify or infer descCol: never keep a column holding Excel serial dates / pure numbers
    const descStatsForCol = (col) => {
      if (col < 0) return { nonEmpty: 0, textCount: 0, numericCount: 0, unique: 0, avgLen: 0 };
      let nonEmpty = 0;
      let textCount = 0;
      let numericCount = 0;
      let totalLen = 0;
      const uniq = new Set();
      for (const r of sampleRows) {
        const v = r[col];
        if (v === null || v === undefined || String(v).trim() === '') continue;
        nonEmpty++;
        if (isAlphabeticDescriptionText(v)) {
          const s = String(v).trim();
          textCount++;
          totalLen += s.length;
          uniq.add(s.toUpperCase());
        } else if (isPureNumericLike(v) || parseFlexibleDate(v)) {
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

    // Never allow categoryCol to collide with balance/date/desc/money columns or contain mostly numbers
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
          if (sanitizeCategoryName(v)) validCat++;
        }
        if (nonEmptyCat > 0 && validCat < Math.ceil(nonEmptyCat * 0.5)) {
          cols.categoryCol = -1;
        }
      }
    }
  }

  return { headerIdx, ...cols };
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

  const normalizeDescForMatch = (s) =>
    String(s || '')
      .toUpperCase()
      .replace(/\s+#\s*0\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();

  const existingByDateStmt = db.prepare(
    'SELECT id, description, deposit, deduct FROM spending_transactions WHERE date = ?'
  );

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
  let updatedCount = 0;
  db.exec('BEGIN IMMEDIATE;');
  try {
    for (const row of staged) {
      const existing = db.prepare('SELECT id FROM spending_transactions WHERE id = ?').get(row.id);
      if (existing) {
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

      // Deduplicate against existing workbook/CSV rows on same date/amount even if whitespace or Excel truncation differs
      const normRowDesc = normalizeDescForMatch(row.description);
      const rowDep = row.deposit !== null && row.deposit !== undefined ? Number(row.deposit.toFixed(2)) : 0;
      const rowDed = row.deduct !== null && row.deduct !== undefined ? Math.abs(Number(row.deduct.toFixed(2))) : 0;
      const sameDateRows = existingByDateStmt.all(row.date);
      const semanticMatch = sameDateRows.find((cand) => {
        const candDep = cand.deposit !== null && cand.deposit !== undefined ? Number(Number(cand.deposit).toFixed(2)) : 0;
        const candDed = cand.deduct !== null && cand.deduct !== undefined ? Math.abs(Number(Number(cand.deduct).toFixed(2))) : 0;
        if (Math.abs(candDep - rowDep) > 0.01 || Math.abs(candDed - rowDed) > 0.01) return false;
        const normCand = normalizeDescForMatch(cand.description);
        if (!normCand || !normRowDesc) return false;
        if (normCand === normRowDesc) return true;
        const minLen = Math.min(normCand.length, normRowDesc.length);
        return minLen >= 25 && (normRowDesc.startsWith(normCand) || normCand.startsWith(normRowDesc));
      });

      if (semanticMatch) {
        updatedCount++;
        db.prepare('UPDATE spending_transactions SET import_time = ?, content_hash = ? WHERE id = ?').run(
          row.importTime,
          row.contentHash,
          semanticMatch.id
        );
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
    const warnings = detectRowOrderDateAnomalies(staged);
    const latestDate = staged.reduce((max, r) => (r.date > max ? r.date : max), '');
    const csvMsg = `Imported ${insertedCount} new posted rows (${staged.length} total retained${latestDate ? `, latest ${latestDate}` : ''}) from ${sourceFilename}.${formatDateWarningsSuffix(warnings)}`;
    const jobMsg = `Imported ${insertedCount} new posted rows (${updatedCount} matched existing, ${staged.length} total retained) from ${sourceFilename}${formatDateWarningsSuffix(warnings)}`;
    const finishedAt = new Date().toISOString();
    db.prepare(`
      INSERT INTO job_runs (id, job_name, status, source_signature, record_count, message, started_at, finished_at)
      VALUES (?, 'checking-csv-import', 'success', ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      contentHash,
      staged.length,
      jobMsg,
      startedAt,
      finishedAt
    );
    db.exec('COMMIT;');

    return {
      status: 'synced',
      message: csvMsg,
      sourceFilename,
      contentHash,
      insertedCount,
      updatedCount: staged.length - insertedCount,
      retainedCount: staged.length,
      latestDate: latestDate || null,
      importedAt: startedAt,
      warnings,
    };
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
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
  const scoreWorksheet = (name) => {
    const sheetRows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: null });
    const layout = detectBudgetSheetLayout(sheetRows);
    const usable =
      layout.dateCol >= 0 &&
      layout.descCol >= 0 &&
      (layout.depositCol >= 0 || layout.deductCol >= 0 || layout.amountCol >= 0);
    return { name, sheetRows, layout, usable };
  };

  let chosen = null;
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
    throw new Error(
      `Wrong worksheet or missing text Description column: "${sourceFilename}" has [${wb.SheetNames.join(', ')}] and no valid Wells Fargo / Date+Description transaction table.`
    );
  }

  const wsName = chosen.name;
  const rows = chosen.sheetRows;
  const { headerIdx, dateCol, descCol, depositCol, deductCol, amountCol, balanceCol, categoryCol } = chosen.layout;
  const overridesRow = db.prepare("SELECT value_json FROM spending_meta WHERE key = 'overrides'").get();
  const overrides = overridesRow ? JSON.parse(overridesRow.value_json) : {};

  const staged = [];
  const startRow = headerIdx >= 0 ? headerIdx + 1 : 0;
  let alphabeticDescRows = 0;
  for (let i = startRow; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length < 2) continue;
    const dateISO = parseFlexibleDate(r[dateCol]);
    if (!dateISO) continue;
    const rawDescCell = r[descCol];
    const description = String(rawDescCell ?? '').trim();
    if (!description || isExcelFormulaError(description)) continue;
    if (isPureNumericLike(rawDescCell) && parseFlexibleDate(rawDescCell) === dateISO) continue;
    if (isAlphabeticDescriptionText(description)) alphabeticDescRows++;

    let deposit = depositCol >= 0 ? parseMoneyCell(r[depositCol]) : null;
    const deductRaw = deductCol >= 0 ? parseMoneyCell(r[deductCol]) : null;
    let deduct = deductRaw !== null ? (deductRaw > 0 ? -deductRaw : deductRaw) : null;

    if (deposit === null && deduct === null && amountCol >= 0) {
      const singleAmt = parseMoneyCell(r[amountCol]);
      if (singleAmt !== null) {
        if (singleAmt >= 0) deposit = singleAmt;
        else deduct = singleAmt;
      }
    }

    const balance = balanceCol >= 0 ? parseMoneyCell(r[balanceCol]) : null;
    const classified = classifyBankTransaction(description, deposit, deduct);
    const id = computeTransactionId({ date: dateISO, description, deposit, deduct, balance, sheetRow: i + 1 }, i + 1);
    const rawCat = categoryCol >= 0 ? sanitizeCategoryName(r[categoryCol]) : '';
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

  if (staged.length === 0 || alphabeticDescRows === 0) {
    throw new Error(`No valid Wells Fargo transaction rows with text descriptions found in "${sourceFilename}" (sheet "${wsName}").`);
  }

  const normalizeWorkbookDesc = (s) =>
    String(s || '')
      .toUpperCase()
      .replace(/\s+#\s*0\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim();

  const insertTx = db.prepare(`
    INSERT INTO spending_transactions (
      id, year, month, date, description, deposit, deduct, balance, category, kind,
      sheet_row, source_file, import_time, content_hash
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      sheet_row = excluded.sheet_row,
      balance = excluded.balance,
      source_file = excluded.source_file,
      import_time = excluded.import_time,
      content_hash = excluded.content_hash
  `);
  const updateMatched = db.prepare(`
    UPDATE spending_transactions
    SET description = ?, deposit = ?, deduct = ?, balance = ?, category = ?, kind = ?,
        sheet_row = ?, source_file = ?, import_time = ?, content_hash = ?
    WHERE id = ?
  `);

  const minDate = staged.reduce((min, r) => (r.date < min ? r.date : min), staged[0].date);
  const maxDate = staged.reduce((max, r) => (r.date > max ? r.date : max), staged[0].date);

  let insertedCount = 0;
  let updatedCount = 0;
  db.exec('BEGIN IMMEDIATE;');
  try {
    const existingRows = db
      .prepare(
        'SELECT id, date, description, deposit, deduct, balance, category, kind, sheet_row, source_file FROM spending_transactions WHERE date BETWEEN ? AND ?'
      )
      .all(minDate, maxDate);
    const byId = new Map(existingRows.map((r) => [r.id, r]));
    const byDate = new Map();
    for (const er of existingRows) {
      const list = byDate.get(er.date) || [];
      list.push(er);
      byDate.set(er.date, list);
    }

    const consumedIds = new Set();
    const keptIds = new Set();
    const unmatched = [];

    // Pass 1: exact ID matches first
    for (const row of staged) {
      const exact = byId.get(row.id);
      if (exact && !consumedIds.has(exact.id)) {
        consumedIds.add(exact.id);
        keptIds.add(exact.id);
        updatedCount++;
        const isDefaultFallbackCat =
          !exact.category || exact.category === 'Other / review' || exact.category === 'Deposit / other';
        const preservedCat = overrides[exact.id] || (isDefaultFallbackCat ? row.category : exact.category);
        updateMatched.run(
          row.description,
          row.deposit,
          row.deduct,
          row.balance,
          preservedCat,
          row.kind,
          row.sheetRow,
          row.sourceFile,
          row.importTime,
          row.contentHash,
          exact.id
        );
      } else {
        unmatched.push(row);
      }
    }

    // Pass 2: semantic matches (handles shifted rows AND updated running balances)
    for (const row of unmatched) {
      const normRow = normalizeWorkbookDesc(row.description);
      const rowDep = row.deposit !== null && row.deposit !== undefined ? Number(row.deposit.toFixed(2)) : 0;
      const rowDed = row.deduct !== null && row.deduct !== undefined ? Math.abs(Number(row.deduct.toFixed(2))) : 0;
      const rowBal = row.balance !== null && row.balance !== undefined ? Number(row.balance.toFixed(2)) : null;

      const candidates = (byDate.get(row.date) || []).filter((c) => {
        if (consumedIds.has(c.id)) return false;
        const cDep = c.deposit !== null && c.deposit !== undefined ? Number(Number(c.deposit).toFixed(2)) : 0;
        const cDed = c.deduct !== null && c.deduct !== undefined ? Math.abs(Number(Number(c.deduct).toFixed(2))) : 0;
        if (Math.abs(cDep - rowDep) > 0.01 || Math.abs(cDed - rowDed) > 0.01) return false;
        const normCand = normalizeWorkbookDesc(c.description);
        if (!normCand || !normRow) return false;
        if (normCand === normRow) return true;
        const minLen = Math.min(normCand.length, normRow.length);
        return minLen >= 20 && (normRow.startsWith(normCand) || normCand.startsWith(normRow));
      });

      let chosen = null;
      if (candidates.length > 0) {
        if (rowBal !== null) {
          chosen = candidates.find(
            (c) => c.balance !== null && Math.abs(Number(Number(c.balance).toFixed(2)) - rowBal) <= 0.01
          );
        }
        if (!chosen) chosen = candidates[0];
      }

      if (chosen) {
        consumedIds.add(chosen.id);
        keptIds.add(chosen.id);
        updatedCount++;
        const isDefaultFallbackCat =
          !chosen.category || chosen.category === 'Other / review' || chosen.category === 'Deposit / other';
        const preservedCat = overrides[chosen.id] || (isDefaultFallbackCat ? row.category : chosen.category);
        updateMatched.run(
          row.description,
          row.deposit,
          row.deduct,
          row.balance,
          preservedCat,
          row.kind,
          row.sheetRow,
          row.sourceFile,
          row.importTime,
          row.contentHash,
          chosen.id
        );
      } else {
        insertedCount++;
        keptIds.add(row.id);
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

    // For full workbook snapshots, prune superseded older workbook/CSV duplicates within the covered date range
    if (staged.length >= 50) {
      const deleteTx = db.prepare('DELETE FROM spending_transactions WHERE id = ?');
      for (const er of existingRows) {
        if (keptIds.has(er.id)) continue;
        if (/^(?:Budget-New.*\.xlsx|Checking.*\.csv)$/i.test(String(er.source_file || ''))) {
          deleteTx.run(er.id);
        }
      }
    }
    const warnings = detectRowOrderDateAnomalies(staged);
    const latestDate = staged.reduce((max, r) => (r.date > max ? r.date : max), '');
    const finishedAt = new Date().toISOString();
    const msg = `Imported ${insertedCount} new records (${updatedCount} existing matched, ${staged.length} total rows${latestDate ? `, latest ${latestDate}` : ''}) from ${sourceFilename}${formatDateWarningsSuffix(warnings)}`;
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
      warnings,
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
