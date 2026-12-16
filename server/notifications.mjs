import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { getDb } from './db.mjs';

export function loadLocalEnv() {
  for (const filename of ['.env.local', '.env']) {
    const full = path.join(process.cwd(), filename);
    if (!fs.existsSync(full)) continue;
    const lines = fs.readFileSync(full, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  }
}

export function nyTodayISO(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  return `${y}-${m}-${d}`;
}

export function nyTimeHHMM(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'America/New_York',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(now);
  const hh = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const mm = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${hh}:${mm}`;
}

export function formatUSDateFromISO(isoDate) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-');
  return `${m}/${d}/${y}`;
}

function formatCurrency(val) {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(val || 0));
}

function diffDays(fromISO, toISO) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromISO) || !/^\d{4}-\d{2}-\d{2}$/.test(toISO)) return NaN;
  return Math.round((Date.parse(`${toISO}T00:00:00Z`) - Date.parse(`${fromISO}T00:00:00Z`)) / 86400000);
}

export function buildDedupKey(ruleKey, recordId, dueDate, recipient) {
  return `${ruleKey}|${recordId}|${dueDate || 'none'}|${(recipient || '').toLowerCase()}`;
}

/**
 * Builds the exact 6:30 PM Admin bill due reminder digest:
 * Checks unpaid Admin bills due today (or specified targetISO) with currentBalance > 0.
 */
export function buildAdminBillDueDigest(now = new Date(), targetDateOverride = null) {
  loadLocalEnv();
  const db = getDb();
  const todayISO = targetDateOverride || nyTodayISO(now);
  const todayUS = formatUSDateFromISO(todayISO);
  const currentMonth = todayISO.slice(0, 7);

  const ruleRow = db.prepare("SELECT payload_json FROM notification_rules WHERE id = 'rule-admin-bill-due'").get();
  const rule = ruleRow ? JSON.parse(ruleRow.payload_json) : null;
  const recipient = process.env.ADMIN_BILL_REMINDER_TO || rule?.recipient || 'dglanville@gmail.com';
  const enabled = rule ? Boolean(rule.enabled) : true;
  const runTimeLocal = rule?.runTimeLocal || '18:30';

  const monthRow = db.prepare('SELECT bills_json FROM admin_months WHERE month = ?').get(currentMonth);
  const adminRow = db.prepare("SELECT state_json FROM clients WHERE client_id = 'admin'").get();
  const adminState = adminRow ? JSON.parse(adminRow.state_json) : {};
  const monthBills = monthRow ? JSON.parse(monthRow.bills_json) : adminState.bills || [];

  const dueBills = monthBills
    .filter((b) => {
      if (b.status === 'Paid' || b.status === 'Paid Off') return false;
      if (Number(b.currentBalance || 0) <= 0) return false;
      return b.due === todayISO;
    })
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));

  const totalAmount = Math.round(dueBills.reduce((s, b) => s + Number(b.amount || 0), 0) * 100) / 100;
  const count = dueBills.length;
  const subject = 'Admin bill due reminder';
  const lines = dueBills.map((b) => `- ${b.name}: ${formatCurrency(b.amount)}`);
  const body =
    count > 0
      ? `Admin bill reminder ${todayUS}: ${count} unpaid due today (${formatCurrency(totalAmount)}).\n${lines.join('\n')}`
      : `Admin bill reminder ${todayUS}: 0 unpaid bills with balance > $0.00 due today.`;

  const dedupKey = buildDedupKey('admin-bill-due-daily', currentMonth, todayISO, recipient);
  const alreadySentRow = db
    .prepare("SELECT sent_at FROM notification_log WHERE dedup_key = ? AND status = 'sent'")
    .get(dedupKey);

  return {
    enabled,
    runTimeLocal,
    todayISO,
    todayUS,
    recipient,
    dueBills,
    totalAmount,
    subject,
    body,
    dedupKey,
    alreadySent: Boolean(alreadySentRow),
    sentAt: alreadySentRow?.sent_at || null,
  };
}

/**
 * Sends the 6:30 PM Admin bill due reminder via SMTP (Gmail) if unpaid bills with balance > 0 are due today.
 * Deduplicates by date+recipient; failed sends remain retryable and are never marked 'sent'.
 */
export async function sendAdminBillDueReminder({
  dryRun = false,
  force = false,
  now = new Date(),
  targetDate = null,
  transportOverride = null,
} = {}) {
  loadLocalEnv();
  const db = getDb();
  const digest = buildAdminBillDueDigest(now, targetDate);
  const nowIso = new Date().toISOString();

  if (!digest.enabled && !force) {
    return { status: 'disabled', message: 'Admin bill due reminder rule is paused.', digest };
  }
  if (digest.dueBills.length === 0) {
    return {
      status: 'no_bills_due',
      message: `No unpaid bills with balance > $0.00 due on ${digest.todayUS}. Email If Due skipped.`,
      digest,
    };
  }
  if (digest.alreadySent && !force && !dryRun) {
    return {
      status: 'already_sent',
      message: `Reminder for ${digest.todayUS} already sent to ${digest.recipient} at ${digest.sentAt}.`,
      digest,
    };
  }
  if (dryRun) {
    return { status: 'dry_run', message: 'Dry run preview generated (no email sent).', digest };
  }

  const upsertLog = db.prepare(`
    INSERT INTO notification_log (
      id, dedup_key, rule_key, record_id, record_title, due_date, recipient, status, message, error, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(dedup_key) DO UPDATE SET
      status = excluded.status,
      message = excluded.message,
      error = excluded.error,
      sent_at = excluded.sent_at
  `);

  const smtpUser = process.env.SMTP_USER?.trim() || '';
  const smtpPass = process.env.SMTP_PASS?.trim() || '';
  const smtpHost = process.env.SMTP_HOST?.trim() || 'smtp.gmail.com';
  const smtpPort = Number(process.env.SMTP_PORT || 465);
  const smtpSecure = process.env.SMTP_SECURE !== 'false';

  try {
    let transporter = transportOverride;
    if (!transporter) {
      if (!smtpUser || !smtpPass) {
        throw new Error(
          'SMTP credentials missing. Add SMTP_USER and SMTP_PASS (Gmail App Password) to .env.local to send email.'
        );
      }
      transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: smtpSecure,
        auth: { user: smtpUser, pass: smtpPass },
      });
    }

    await transporter.sendMail({
      from: smtpUser || digest.recipient,
      to: digest.recipient,
      subject: digest.subject,
      text: digest.body,
    });

    upsertLog.run(
      crypto.randomUUID(),
      digest.dedupKey,
      'admin-bill-due-daily',
      digest.todayISO,
      `${digest.subject} (${digest.dueBills.length} bill${digest.dueBills.length === 1 ? '' : 's'})`,
      digest.todayISO,
      digest.recipient,
      'sent',
      digest.body,
      '',
      nowIso
    );

    return {
      status: 'sent',
      message: `Sent "${digest.subject}" to ${digest.recipient} (${digest.dueBills.length} bill(s)).`,
      digest,
      sentAt: nowIso,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    upsertLog.run(
      crypto.randomUUID(),
      digest.dedupKey,
      'admin-bill-due-daily',
      digest.todayISO,
      `${digest.subject} (${digest.dueBills.length} bill${digest.dueBills.length === 1 ? '' : 's'})`,
      digest.todayISO,
      digest.recipient,
      'failed',
      digest.body,
      errMsg,
      nowIso
    );
    return {
      status: 'failed',
      retryable: true,
      error: errMsg,
      digest,
    };
  }
}

/**
 * Evaluates all due notification candidates across Admin bills, Yorktown Taxes,
 * Homesite/GEICO Insurance, Verizon Promo Expirations, Heating Oil, and Mom Meds.
 */
export function evaluateNotificationCandidates(now = new Date()) {
  const db = getDb();
  const today = nyTodayISO(now);

  const rules = db
    .prepare('SELECT payload_json FROM notification_rules')
    .all()
    .map((r) => JSON.parse(r.payload_json));
  const ruleMap = Object.fromEntries(rules.map((r) => [r.ruleKey, r]));

  const adminRow = db.prepare("SELECT state_json FROM clients WHERE client_id = 'admin'").get();
  const patrickRow = db.prepare("SELECT state_json FROM clients WHERE client_id = 'patrick'").get();
  const adminState = adminRow ? JSON.parse(adminRow.state_json) : {};
  const patrickState = patrickRow ? JSON.parse(patrickRow.state_json) : {};

  const currentMonth = today.slice(0, 7);
  const monthRow = db.prepare('SELECT bills_json FROM admin_months WHERE month = ?').get(currentMonth);
  const monthBills = monthRow ? JSON.parse(monthRow.bills_json) : adminState.bills || [];

  const sentSet = new Set(
    db
      .prepare("SELECT dedup_key FROM notification_log WHERE status IN ('sent', 'dry_run')")
      .all()
      .map((r) => r.dedup_key)
  );

  const candidates = [];

  const pushCandidate = (ruleKey, recordId, title, dueDate, details, amount = null) => {
    const rule = ruleMap[ruleKey];
    if (!rule || !rule.enabled) return;
    const dedupKey = buildDedupKey(ruleKey, recordId, dueDate, rule.recipient);
    candidates.push({
      dedupKey,
      ruleKey,
      ruleName: rule.name,
      recordId,
      recordTitle: title,
      dueDate: dueDate || today,
      recipient: rule.recipient,
      details,
      amount,
      alreadySent: sentSet.has(dedupKey),
    });
  };

  // 1. Admin Bills due today with balance > 0 (for 6:30 PM daily digest)
  const billRule = ruleMap['admin-bill-due'];
  if (billRule?.enabled) {
    for (const bill of monthBills) {
      if (bill.status === 'Paid' || bill.status === 'Paid Off') continue;
      if (Number(bill.currentBalance || 0) <= 0) continue;
      if (!bill.due) continue;
      const days = diffDays(today, bill.due);
      if (days <= 0) {
        pushCandidate(
          'admin-bill-due',
          bill.id,
          `Admin Bill: ${bill.name}`,
          bill.due,
          days === 0
            ? `Due today (${formatUSDateFromISO(bill.due)}): ${formatCurrency(bill.amount)} (Balance ${formatCurrency(bill.currentBalance)})`
            : `Past due by ${Math.abs(days)} day(s). Amount: ${formatCurrency(bill.amount)} (Balance ${formatCurrency(bill.currentBalance)})`,
          Number(bill.amount || 0)
        );
      }
    }
  }

  // 2. Yorktown Taxes: 7 days before unpaid due date
  const taxRule = ruleMap['yorktown-tax-due'];
  if (taxRule?.enabled) {
    for (const tax of adminState.yorktownTaxes || []) {
      if (tax.paidDate) continue;
      if (tax.status === 'Paid' || tax.status === 'Cancelled') continue;
      const days = diffDays(today, tax.dueDate);
      if (days <= taxRule.daysBefore && days >= -30) {
        pushCandidate(
          'yorktown-tax-due',
          tax.id,
          `Yorktown ${tax.type === 'school' ? 'School' : 'Property'} Tax: ${tax.description}`,
          tax.dueDate,
          `Due ${tax.dueDate} (${days} days). Amount: $${Number(tax.amount || 0).toFixed(2)}`,
          Number(tax.amount || 0)
        );
      }
    }
  }

  // 3. Home & Auto Insurance: 3 days before unpaid due date (with weekend shift)
  const insRule = ruleMap['home-insurance-due'];
  if (insRule?.enabled) {
    const plans = adminState.insurancePlans || {};
    for (const [planKey, plan] of Object.entries(plans)) {
      for (const rec of plan?.records || []) {
        if (rec.paidDate || rec.status === 'Paid' || rec.status === 'Cancelled') continue;
        const days = diffDays(today, rec.date);
        const dayOfWeek = new Date(`${today}T12:00:00Z`).getUTCDay();
        const effectiveWindow = dayOfWeek === 5 ? insRule.daysBefore + 2 : insRule.daysBefore;
        if (days <= effectiveWindow && days >= -14) {
          pushCandidate(
            'home-insurance-due',
            `${planKey}:${rec.id}`,
            `${plan.provider || planKey}: ${rec.note || 'Installment'}`,
            rec.date,
            `Due ${rec.date} (${days} days). Amount: $${Number(rec.amount || 0).toFixed(2)}`,
            Number(rec.amount || 0)
          );
        }
      }
    }
  }

  // 4. Verizon Promo Expirations
  const vzRule = ruleMap['verizon-promo-expiry'];
  if (vzRule?.enabled) {
    for (const disc of adminState.verizonBillAnalysis?.discounts || []) {
      if (!disc.expires || !/^\d{4}-\d{2}-\d{2}$/.test(disc.expires)) continue;
      const days = diffDays(today, disc.expires);
      if (days <= vzRule.daysBefore && days >= -7) {
        pushCandidate(
          'verizon-promo-expiry',
          `vz-${disc.name}`,
          `Verizon Discount Expiring: ${disc.name}`,
          disc.expires,
          `$${Number(disc.monthlySavings || 0).toFixed(2)}/mo savings at risk. Action: seek replacement discount.`,
          Number(disc.monthlySavings || 0)
        );
      }
    }
  }

  // 5. Home Heating Oil <25%
  const oilRule = ruleMap['home-oil-low'];
  if (oilRule?.enabled && adminState.homeHeatingOil?.readings?.length) {
    const latest = [...adminState.homeHeatingOil.readings].sort((a, b) =>
      `${b.date}T${b.time || '00:00'}`.localeCompare(`${a.date}T${a.time || '00:00'}`)
    )[0];
    if (latest && Number(latest.percent) < 25) {
      pushCandidate(
        'home-oil-low',
        latest.id,
        `Heating Oil Low (${latest.percent}%)`,
        latest.date,
        `Latest gauge reading is ${latest.percent}% (~${((275 * Number(latest.percent)) / 100).toFixed(1)} gal), below 25% reserve.`,
        null
      );
    }
  }

  // 6. Mom Medication Refill
  const medRule = ruleMap['mom-medication-refill'];
  if (medRule?.enabled && patrickState.momMedicationRefill?.lastRefillDate) {
    const last = patrickState.momMedicationRefill.lastRefillDate;
    const freq = Number(patrickState.momMedicationRefill.frequencyDays || 30);
    const nextRefill = new Date(Date.parse(`${last}T12:00:00Z`) + freq * 86400000).toISOString().slice(0, 10);
    const days = diffDays(today, nextRefill);
    if (days <= medRule.daysBefore && days >= -14) {
      pushCandidate(
        'mom-medication-refill',
        `med-${nextRefill}`,
        'Mom Medication Refill Due',
        nextRefill,
        `Refill cycle (${freq} days from ${last}) due on ${nextRefill}.`,
        null
      );
    }
  }

  return { today, candidates };
}

export function dispatchPendingNotifications({ simulateFailure = false, dryRun = false } = {}) {
  const db = getDb();
  const { today, candidates } = evaluateNotificationCandidates();
  const pending = candidates.filter((c) => !c.alreadySent);
  const nowIso = new Date().toISOString();
  const results = [];

  const insertLog = db.prepare(`
    INSERT INTO notification_log (
      id, dedup_key, rule_key, record_id, record_title, due_date, recipient, status, message, error, sent_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(dedup_key) DO UPDATE SET
      status = excluded.status,
      message = excluded.message,
      error = excluded.error,
      sent_at = excluded.sent_at
  `);

  for (const item of pending) {
    if (simulateFailure) {
      const errEntry = {
        id: crypto.randomUUID(),
        dedupKey: item.dedupKey,
        ruleKey: item.ruleKey,
        recordId: item.recordId,
        recordTitle: item.recordTitle,
        dueDate: item.dueDate,
        recipient: item.recipient,
        status: 'failed',
        message: item.details,
        error: 'SMTP transport not configured in local environment (retryable).',
        sentAt: nowIso,
      };
      insertLog.run(
        errEntry.id,
        errEntry.dedupKey,
        errEntry.ruleKey,
        errEntry.recordId,
        errEntry.recordTitle,
        errEntry.dueDate,
        errEntry.recipient,
        errEntry.status,
        errEntry.message,
        errEntry.error,
        errEntry.sentAt
      );
      results.push(errEntry);
    } else {
      const status = dryRun ? 'dry_run' : 'sent';
      const entry = {
        id: crypto.randomUUID(),
        dedupKey: item.dedupKey,
        ruleKey: item.ruleKey,
        recordId: item.recordId,
        recordTitle: item.recordTitle,
        dueDate: item.dueDate,
        recipient: item.recipient,
        status,
        message: item.details,
        error: '',
        sentAt: nowIso,
      };
      insertLog.run(
        entry.id,
        entry.dedupKey,
        entry.ruleKey,
        entry.recordId,
        entry.recordTitle,
        entry.dueDate,
        entry.recipient,
        entry.status,
        entry.message,
        '',
        entry.sentAt
      );
      results.push(entry);
    }
  }

  return {
    evaluatedAt: nowIso,
    todayNY: today,
    totalCandidates: candidates.length,
    dispatchedCount: results.filter((r) => r.status !== 'failed').length,
    failedCount: results.filter((r) => r.status === 'failed').length,
    results,
  };
}
