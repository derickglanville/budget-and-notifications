import { DatabaseSync } from 'node:sqlite';
import { DB_PATH, getDb } from './db.mjs';

const ALLOWED_LEADING_KEYWORDS = new Set(['SELECT', 'WITH', 'PRAGMA', 'EXPLAIN']);
const ALLOWED_PRAGMAS = new Set([
  'table_info',
  'table_xinfo',
  'index_list',
  'index_info',
  'foreign_key_list',
  'database_list',
  'table_list',
  'pragma_list',
  'compile_options',
]);

/**
 * Strip SQL comments while preserving string and identifier literals,
 * and verify the input contains a single read-only statement.
 */
export function validateReadOnlySql(rawSql) {
  if (typeof rawSql !== 'string') {
    throw new Error('SQL query must be a string.');
  }

  let out = '';
  let i = 0;
  const n = rawSql.length;
  let inSingle = false;
  let inDouble = false;
  let inBracket = false;
  let semicolonCount = 0;
  let hasContentAfterSemicolon = false;

  while (i < n) {
    const ch = rawSql[i];
    const next = rawSql[i + 1];

    if (inSingle) {
      out += ch;
      if (ch === "'" && next === "'") {
        out += next;
        i += 2;
        continue;
      }
      if (ch === "'") inSingle = false;
      i++;
      continue;
    }

    if (inDouble) {
      out += ch;
      if (ch === '"' && next === '"') {
        out += next;
        i += 2;
        continue;
      }
      if (ch === '"') inDouble = false;
      i++;
      continue;
    }

    if (inBracket) {
      out += ch;
      if (ch === ']') inBracket = false;
      i++;
      continue;
    }

    // Line comment
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < n && rawSql[i] !== '\n') i++;
      out += ' ';
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(rawSql[i] === '*' && rawSql[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      if (semicolonCount > 0) hasContentAfterSemicolon = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
      if (semicolonCount > 0) hasContentAfterSemicolon = true;
      out += ch;
      i++;
      continue;
    }
    if (ch === '[') {
      inBracket = true;
      if (semicolonCount > 0) hasContentAfterSemicolon = true;
      out += ch;
      i++;
      continue;
    }

    if (ch === ';') {
      semicolonCount++;
      if (semicolonCount > 1) {
        throw new Error('Only a single SQL statement may be executed at a time.');
      }
      i++;
      continue;
    }

    if (semicolonCount > 0 && !/\s/.test(ch)) {
      hasContentAfterSemicolon = true;
    }
    if (semicolonCount === 0) {
      out += ch;
    }
    i++;
  }

  if (hasContentAfterSemicolon) {
    throw new Error('Only a single SQL statement may be executed at a time.');
  }

  const cleaned = out.trim();
  if (!cleaned) {
    throw new Error('Please enter a SQL query.');
  }

  const firstWordMatch = cleaned.match(/^([a-zA-Z_]+)/);
  const firstWord = firstWordMatch ? firstWordMatch[1].toUpperCase() : '';
  if (!ALLOWED_LEADING_KEYWORDS.has(firstWord)) {
    throw new Error('Read-only mode: only SELECT, WITH, PRAGMA, and EXPLAIN queries are permitted.');
  }

  if (firstWord === 'PRAGMA') {
    if (cleaned.includes('=')) {
      throw new Error('Read-only mode: PRAGMA assignments are not permitted.');
    }
    const pragmaMatch = cleaned.match(/^PRAGMA\s+(?:[a-zA-Z_][a-zA-Z0-9_]*\.)?([a-zA-Z_][a-zA-Z0-9_]*)/i);
    const pragmaName = pragmaMatch ? pragmaMatch[1].toLowerCase() : '';
    if (!ALLOWED_PRAGMAS.has(pragmaName)) {
      throw new Error(`PRAGMA "${pragmaName || 'unknown'}" is not allowed in read-only explorer.`);
    }
  }

  return cleaned;
}

function normalizeCellValue(val) {
  if (val === null || val === undefined) return null;
  if (typeof val === 'bigint') {
    return val <= Number.MAX_SAFE_INTEGER && val >= Number.MIN_SAFE_INTEGER ? Number(val) : String(val);
  }
  if (val instanceof Uint8Array) {
    return `<BLOB ${val.byteLength} bytes>`;
  }
  return val;
}

function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

/**
 * Inspect all user tables and views in the local SQLite database.
 */
export function listSqliteTables() {
  getDb();
  const roDb = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    const objects = roDb
      .prepare(
        "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type ASC, name ASC"
      )
      .all();

    const tables = objects.map((obj) => {
      const qName = quoteIdent(obj.name);
      const cols = roDb.prepare(`PRAGMA table_info(${qName})`).all();
      const countRow = roDb.prepare(`SELECT COUNT(*) AS cnt FROM ${qName}`).get();
      return {
        name: obj.name,
        type: obj.type,
        rowCount: Number(countRow?.cnt ?? 0),
        columns: cols.map((c) => ({
          name: c.name,
          type: c.type || 'ANY',
          notNull: Boolean(c.notnull),
          primaryKey: Boolean(c.pk),
        })),
        createSql: obj.sql || '',
      };
    });

    return { tables };
  } finally {
    roDb.close();
  }
}

/**
 * Execute a validated read-only SQL query against the local SQLite database.
 */
export function executeReadOnlySqliteQuery(rawSql, maxRowsInput = 250) {
  const cleanSql = validateReadOnlySql(rawSql);
  const maxRows = Math.max(1, Math.min(Number(maxRowsInput) || 250, 1000));

  getDb();
  const roDb = new DatabaseSync(DB_PATH, { readOnly: true });
  const started = performance.now();
  try {
    const stmt = roDb.prepare(cleanSql);
    const metaCols = typeof stmt.columns === 'function' ? stmt.columns().map((c) => c.name) : [];
    const rows = [];
    let truncated = false;

    for (const row of stmt.iterate()) {
      if (rows.length >= maxRows) {
        truncated = true;
        break;
      }
      const normalized = {};
      for (const [k, v] of Object.entries(row)) {
        normalized[k] = normalizeCellValue(v);
      }
      rows.push(normalized);
    }

    const columns =
      metaCols.length > 0
        ? metaCols
        : rows.length > 0
        ? Object.keys(rows[0])
        : [];

    const elapsedMs = Math.round((performance.now() - started) * 100) / 100;
    return {
      columns,
      rows,
      rowCount: rows.length,
      truncated,
      maxRows,
      elapsedMs,
    };
  } finally {
    roDb.close();
  }
}
