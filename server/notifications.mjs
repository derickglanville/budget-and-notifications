import crypto from 'node:crypto';
import { getDb } from './db.mjs';

function nyTodayISO(now = new Date()) {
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

function diffDays(fromISO, toISO) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fromISO) || !/^\d{4}-\d{2}-\d{2}$/.test(toISO)) return NaN;
  return Math.round((Date.parse(`${toISO}T00:00:00Z`) - Date.parse(`${fromISO}T00:00:00Z`)) / 86400000);
}

export function buildDedupKey(ruleKey, recordId, dueDate, recipient) {
  return `${ruleKey}|${recordId}|${dueDate || 'none'}|${(recipient || '').toLowerCase()}`;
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

  // 1. Admin Bills due within window
  const billRule = ruleMap['admin-bill-due'];
  if (billRule?.enabled) {
    for (const bill of monthBills) {
      if (bill.status === 'Paid' || bill.status === 'Paid Off') continue;
      if (!bill.due) continue;
      const days = diffDays(today, bill.due);
      if (days <= billRule.daysBefore) {
        pushCandidate(
          'admin-bill-due',
          bill.id,
          `Admin Bill: ${bill.name}`,
          bill.due,
          days < 0
            ? `Past due by ${Math.abs(days)} day(s). Amount: $${Number(bill.amount || 0).toFixed(2)}`
            : `Due in ${days} day(s) on ${bill.due}. Amount: $${Number(bill.amount || 0).toFixed(2)}`,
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

  // 3. Home & Auto Insurance: 3 days before unpaid due date (with weekend shift: if due Mon/Sun/Sat check early)
  const insRule = ruleMap['home-insurance-due'];
  if (insRule?.enabled) {
    const plans = adminState.insurancePlans || {};
    for (const [planKey, plan] of Object.entries(plans)) {
      for (const rec of plan?.records || []) {
        if (rec.paidDate || rec.status === 'Paid' || rec.status === 'Cancelled') continue;
        const days = diffDays(today, rec.date);
        // Weekend handling: extend window +2 days if today is Friday so Monday due dates notify before weekend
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
      // Section 11: A failed send remains retryable and must not be marked sent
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
