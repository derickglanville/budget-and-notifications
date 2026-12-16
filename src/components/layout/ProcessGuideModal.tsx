import React from 'react';
import { BookOpen, CheckCircle2, Layers, Shield, Smartphone } from 'lucide-react';
import { Modal } from './Modal.tsx';

export const ProcessGuideModal: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => (
  <Modal
    open={open}
    onClose={onClose}
    title="Process Guide & Operations Architecture"
    subtitle="How desktop, iPad, iPhone, SQLite server, and automated helpers stay synchronized"
    size="lg"
  >
    <div className="space-y-5 text-sm">
      <section className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-4 dark:border-slate-800 dark:bg-slate-800/50">
        <h3 className="flex items-center gap-2 font-semibold text-[#1a1917] dark:text-slate-100">
          <Layers className="h-4 w-4 text-[#1f7a4c]" />
          Four-Layer Data Source Separation
        </h3>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-[#4a463f] dark:text-slate-300">
          <li><strong>Authoritative Server State (SQLite):</strong> Holds all client workspaces, 69+ Admin monthly budgets, archives, and spending rows with server timestamps.</li>
          <li><strong>Home Helper Importers:</strong> Validates and ingests <code>Budget-New.xlsx</code>, Wells Fargo <code>Checking.csv</code>, Verizon PDFs, and oil gauge photos idempotently via SHA-256 content hashes.</li>
          <li><strong>Derived Analytics:</strong> Monthly cash flow, revolving interest, 100-baseline indexed balance progress, HDD weather normalization, and credit utilization compute consistently from the same snapshot.</li>
          <li><strong>Offline Browser Cache (IndexedDB):</strong> Protects pending edits offline without hitting iOS 5MB <code>localStorage</code> limits; never silently substitutes stale data when checking server freshness.</li>
        </ul>
      </section>

      <section className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-[#e3dfd4] p-4 dark:border-slate-800">
          <h4 className="flex items-center gap-2 font-semibold">
            <Smartphone className="h-4 w-4 text-[#1f7a4c]" />
            iPad &amp; iPhone Usage
          </h4>
          <p className="mt-1.5 text-xs text-[#5c5953] dark:text-slate-400">
            Add to Home Screen in Safari to install as a full-screen PWA. Mobile Monthly Bills automatically switches to a touch-friendly 1-bill-at-a-time browser with <strong>All / Due soon / Unpaid / Paid</strong> filters, Prev/Next position indicator, and Sync Latest.
          </p>
        </div>
        <div className="rounded-xl border border-[#e3dfd4] p-4 dark:border-slate-800">
          <h4 className="flex items-center gap-2 font-semibold">
            <Shield className="h-4 w-4 text-[#1f7a4c]" />
            Recurring Rules &amp; Exceptions
          </h4>
          <p className="mt-1.5 text-xs text-[#5c5953] dark:text-slate-400">
            Yorktown School Tax ($4,275.12 Jan 31 / $4,275.11 Sep 15) and Property Tax ($5,032.19 Apr 30) recur automatically. Dec 14, 2026 Home Insurance is marked Paid ($0 Admin due) and resumes at $3,600.72 in 2027+.
          </p>
        </div>
      </section>

      <section className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 dark:border-emerald-800/60 dark:bg-emerald-950/30">
        <h4 className="flex items-center gap-2 font-semibold text-emerald-900 dark:text-emerald-200">
          <CheckCircle2 className="h-4 w-4" />
          Notification Deduplication Schedule
        </h4>
        <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-300">
          Every alert uses deduplication key <code>rule + record + dueDate + recipient</code>. Home Insurance triggers 3 days before due (with weekend lookahead); Yorktown Taxes 7 days before due; Admin Bills daily at 6:30 PM ET; Heating Oil under 25% reserve.
        </p>
      </section>
    </div>
  </Modal>
);
