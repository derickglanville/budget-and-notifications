import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT_DIR = process.cwd();
export const DATA_DIR = path.join(ROOT_DIR, 'data');
export const BACKUP_DIR = path.join(ROOT_DIR, 'backups');
export const DB_PATH = path.join(DATA_DIR, 'budget-app.db');

let dbInstance = null;

export function getDb() {
  if (dbInstance) return dbInstance;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(BACKUP_DIR, { recursive: true });

  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (
      client_id TEXT PRIMARY KEY,
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL,
      pin_code TEXT NOT NULL DEFAULT '',
      archive_version TEXT NOT NULL DEFAULT '',
      state_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_months (
      month TEXT PRIMARY KEY,
      monthly_budget_fund REAL NOT NULL DEFAULT 5000,
      monthly_cash_used REAL NOT NULL DEFAULT 1000,
      copied_forward_from TEXT,
      deleted_keys_json TEXT NOT NULL DEFAULT '[]',
      deleted_names_json TEXT NOT NULL DEFAULT '[]',
      historical_import INTEGER NOT NULL DEFAULT 0,
      bills_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL,
      updated_by TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_archives (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      month TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (kind, id)
    );
    CREATE INDEX IF NOT EXISTS idx_archives_kind_created ON admin_archives(kind, created_at DESC);

    CREATE TABLE IF NOT EXISTS spending_transactions (
      id TEXT PRIMARY KEY,
      year INTEGER NOT NULL,
      month TEXT NOT NULL,
      date TEXT NOT NULL,
      description TEXT NOT NULL,
      deposit REAL,
      deduct REAL,
      balance REAL,
      category TEXT NOT NULL,
      kind TEXT NOT NULL,
      sheet_row INTEGER,
      source_file TEXT NOT NULL DEFAULT '',
      import_time TEXT NOT NULL DEFAULT '',
      content_hash TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_spending_month ON spending_transactions(month, date DESC);
    CREATE INDEX IF NOT EXISTS idx_spending_date ON spending_transactions(date DESC);

    CREATE TABLE IF NOT EXISTS spending_meta (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS media_blobs (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      vehicle_id TEXT NOT NULL DEFAULT '',
      record_id TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT '',
      mime TEXT NOT NULL DEFAULT 'image/jpeg',
      data_base64 TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_rules (
      id TEXT PRIMARY KEY,
      payload_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notification_log (
      id TEXT PRIMARY KEY,
      dedup_key TEXT UNIQUE NOT NULL,
      rule_key TEXT NOT NULL,
      record_id TEXT NOT NULL,
      record_title TEXT NOT NULL,
      due_date TEXT NOT NULL,
      recipient TEXT NOT NULL,
      status TEXT NOT NULL,
      message TEXT NOT NULL,
      error TEXT NOT NULL DEFAULT '',
      sent_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS job_runs (
      id TEXT PRIMARY KEY,
      job_name TEXT NOT NULL,
      status TEXT NOT NULL,
      source_signature TEXT NOT NULL DEFAULT '',
      record_count INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL DEFAULT '',
      started_at TEXT NOT NULL,
      finished_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS backups (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      kind TEXT NOT NULL,
      file_path TEXT NOT NULL,
      summary_json TEXT NOT NULL
    );
  `);

  dbInstance = db;
  return db;
}
