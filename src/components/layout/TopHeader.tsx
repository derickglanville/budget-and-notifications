import React, { useState } from 'react';
import {
  AlertCircle,
  Bell,
  BookOpen,
  CheckCircle2,
  CloudUpload,
  Database,
  FileBarChart2,
  History,
  Menu,
  Monitor,
  Moon,
  Pill,
  RefreshCw,
  Smartphone,
  Sun,
  Tablet,
  UserCheck,
  X,
} from 'lucide-react';
import { USER_OPTIONS, useApp } from '../../context/AppContext.tsx';
import type { ClientId, DeviceLayoutMode } from '../../types/index.ts';
import { formatDateTimeNY } from '../../utils/dates.ts';

interface TopHeaderProps {
  onOpenDataStore: () => void;
  onOpenCloudSync?: () => void;
  onOpenProcessGuide: () => void;
  onOpenNotifications: () => void;
  onOpenMomMeds: () => void;
  onOpenUrgencyReport: () => void;
  onOpenChangeReport: () => void;
  onOpenHistory: () => void;
  notificationBadgeCount?: number;
}

export const TopHeader: React.FC<TopHeaderProps> = ({
  onOpenDataStore,
  onOpenCloudSync,
  onOpenProcessGuide,
  onOpenNotifications,
  onOpenMomMeds,
  onOpenUrgencyReport,
  onOpenChangeReport,
  onOpenHistory,
  notificationBadgeCount = 0,
}) => {
  const {
    activeClient,
    switchClient,
    currentUser,
    setCurrentUser,
    theme,
    setTheme,
    deviceLayout,
    setDeviceLayout,
    syncLatest,
    syncAndPushToCloud,
    syncing,
    pushingCloud,
    cloudUserEmail,
    diagnostics,
  } = useApp();

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const clients: { id: ClientId; label: string; short: string }[] = [
    { id: 'patrick', label: 'Patrick', short: 'Patrick' },
    { id: 'theodore', label: 'Theodore (Derick)', short: 'Theodore' },
    { id: 'admin', label: 'Admin (Financial)', short: 'Admin' },
  ];

  const layoutOptions: { id: DeviceLayoutMode; label: string; icon: React.ReactNode }[] = [
    { id: 'auto', label: 'Auto', icon: <Monitor className="h-3.5 w-3.5" /> },
    { id: 'desktop', label: 'Desktop', icon: <Monitor className="h-3.5 w-3.5" /> },
    { id: 'ipad', label: 'iPad', icon: <Tablet className="h-3.5 w-3.5" /> },
    { id: 'iphone', label: 'iPhone', icon: <Smartphone className="h-3.5 w-3.5" /> },
  ];

  return (
    <div className="sticky top-2 z-30 mx-auto max-w-[1860px] px-2 pt-2 sm:px-4 safe-pt">
      <header className="rounded-2xl border border-[#e6e2d8] bg-[#faf8f4]/95 shadow-[0_1px_3px_rgba(0,0,0,0.03)] backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/90">
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:px-5">
          {/* Brand + Client Switcher */}
          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3.5">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-[#1f7a4c] to-[#14532d] text-xs font-bold tracking-tight text-[#faf8f4] shadow-xs">
                B&amp;N
              </div>
              <div className="hidden sm:block">
                <h1 className="text-sm font-bold tracking-tight text-[#1a1917] dark:text-slate-100">
                  Budget &amp; Notifications
                </h1>
                <p className="text-[11px] font-medium text-[#6b675e] dark:text-slate-400">
                  Household Operations · America/New_York
                </p>
              </div>
            </div>

            <nav
              aria-label="Client workspaces"
              className="flex items-center rounded-full border border-[#e3dfd4] bg-[#efece4] p-1 dark:border-slate-700 dark:bg-slate-800"
            >
              {clients.map((c) => {
                const active = activeClient === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => switchClient(c.id)}
                    aria-current={active ? 'page' : undefined}
                    className={`touch-target rounded-full px-3 py-1.5 text-xs font-semibold transition sm:px-4 ${
                      active
                        ? 'bg-[#1f7a4c] text-[#faf8f4] shadow-xs'
                        : 'text-[#5c5953] hover:text-[#1a1917] dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    <span className="sm:hidden">{c.short}</span>
                    <span className="hidden sm:inline">{c.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          {/* Right Pill Controls */}
          <div className="flex items-center gap-1.5 sm:gap-2">
            {/* Data Store Freshness Pill */}
            <button
              type="button"
              onClick={onOpenDataStore}
              className={`touch-target inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                diagnostics.source === 'server'
                  ? 'border-[#bbf7d0] bg-[#ecfdf5] text-[#065f46] dark:border-emerald-800/60 dark:bg-emerald-950/40 dark:text-emerald-300'
                  : 'border-[#fde68a] bg-[#fef3c7] text-[#92400e] dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200'
              }`}
              title={`Server saved: ${formatDateTimeNY(diagnostics.serverSaveTime)}`}
            >
              {diagnostics.source === 'server' ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              )}
              <span className="hidden md:inline">
                {diagnostics.source === 'server' ? 'Server current' : diagnostics.source.replace('-', ' ')}
              </span>
              {diagnostics.pendingLocalEdits > 0 && (
                <span className="rounded-full bg-[#c25e00] px-1.5 text-[10px] font-bold text-[#faf8f4]">
                  {diagnostics.pendingLocalEdits}
                </span>
              )}
            </button>

            {diagnostics.helperAvailable && !cloudUserEmail && onOpenCloudSync && (
              <button
                type="button"
                onClick={onOpenCloudSync}
                title="Sign in to Firebase so PC edits upload to your iPad automatically"
                className="touch-target inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
              >
                Cloud Off · Sign In
              </button>
            )}

            {/* Notifications button */}
            <button
              type="button"
              onClick={onOpenNotifications}
              className="touch-target relative inline-flex items-center gap-1.5 rounded-full border border-[#dcd8ce] bg-[#f6f4ef] px-3 py-1.5 text-xs font-semibold text-[#1a1917] hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              aria-label="Notifications and Email Rules"
            >
              <Bell className="h-3.5 w-3.5 text-[#c25e00] dark:text-amber-400" />
              <span className="hidden lg:inline">Alerts</span>
              {notificationBadgeCount > 0 && (
                <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#b91c1c] px-1 text-[10px] font-bold text-[#faf8f4]">
                  {notificationBadgeCount}
                </span>
              )}
            </button>

            {/* Sync Latest */}
            <button
              type="button"
              disabled={syncing || pushingCloud}
              onClick={syncLatest}
              className="touch-target inline-flex items-center gap-1.5 rounded-full bg-[#1f7a4c] px-3 py-1.5 text-xs font-semibold text-[#faf8f4] hover:bg-[#17613b] disabled:opacity-60"
              aria-label="Sync latest data from server"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing && !pushingCloud ? 'animate-spin' : ''}`} />
              <span className="hidden md:inline">{syncing && !pushingCloud ? 'Syncing...' : 'Sync'}</span>
            </button>

            {/* Push to Firebase after Sync (PC local server -> Firebase for mobile) */}
            {diagnostics.helperAvailable && (
              <button
                type="button"
                disabled={syncing || pushingCloud}
                onClick={() => void syncAndPushToCloud()}
                title="Sync latest data and push all local SQLite data to Firebase for mobile devices"
                className="touch-target inline-flex items-center gap-1.5 rounded-full bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
                aria-label="Sync and push data to Firebase"
              >
                <CloudUpload className={`h-3.5 w-3.5 ${pushingCloud ? 'animate-pulse' : ''}`} />
                <span className="hidden md:inline">{pushingCloud ? 'Pushing...' : 'Push'}</span>
              </button>
            )}

            {/* 3-Mode Theme Pill: Light / Lite Dark / Dark */}
            <div
              role="group"
              aria-label="Color scheme"
              className="flex items-center rounded-full border border-[#dcd8ce] bg-[#efece4] p-0.5 dark:border-slate-700 dark:bg-slate-800"
            >
              {[
                { id: 'light' as const, label: 'Light', icon: <Sun className="h-3.5 w-3.5" /> },
                { id: 'lite-dark' as const, label: 'Lite Dark', icon: <Moon className="h-3.5 w-3.5 opacity-80" /> },
                { id: 'dark' as const, label: 'Dark', icon: <Moon className="h-3.5 w-3.5" /> },
              ].map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTheme(opt.id)}
                  title={`${opt.label} color scheme`}
                  className={`touch-target inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-semibold transition ${
                    theme === opt.id
                      ? 'bg-[#1f7a4c] text-[#faf8f4] shadow-xs'
                      : 'text-[#5c5953] hover:text-[#1a1917] dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {opt.icon}
                  <span className="hidden xl:inline">{opt.label}</span>
                </button>
              ))}
            </div>

            {/* Menu / App Actions */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((o) => !o)}
              className="touch-target inline-flex items-center justify-center rounded-full border border-[#dcd8ce] bg-[#f6f4ef] p-2 text-[#1a1917] hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              aria-expanded={mobileMenuOpen}
              aria-label="Toggle app menu and actions"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        </div>

        {/* Collapsible App Actions & Context Bar */}
        {mobileMenuOpen && (
          <div className="border-t border-[#e3dfd4] bg-[#efece4]/70 px-3 py-3 sm:px-5 dark:border-slate-800 dark:bg-slate-950/60">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Actor & Device Layout */}
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs font-medium text-[#5c5953] dark:text-slate-300">
                  <UserCheck className="h-4 w-4 text-[#1f7a4c]" />
                  <span>Actor:</span>
                  <select
                    value={currentUser}
                    onChange={(e) => setCurrentUser(e.target.value)}
                    className="rounded-full border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs text-[#1a1917] dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                  >
                    {USER_OPTIONS.map((u) => (
                      <option key={u} value={u}>
                        {u}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="flex items-center gap-1 rounded-full border border-[#dcd8ce] bg-[#faf8f4] p-0.5 dark:border-slate-700 dark:bg-slate-800">
                  {layoutOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setDeviceLayout(opt.id)}
                      className={`touch-target inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium ${
                        deviceLayout === opt.id
                          ? 'bg-[#1f7a4c] text-[#faf8f4]'
                          : 'text-[#5c5953] hover:bg-[#efece4] dark:text-slate-300 dark:hover:bg-slate-700'
                      }`}
                    >
                      {opt.icon}
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* App Action Buttons */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenProcessGuide();
                  }}
                  className="touch-target inline-flex items-center gap-1.5 rounded-full border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e9e5dc] dark:border-slate-700 dark:bg-slate-800"
                >
                  <BookOpen className="h-3.5 w-3.5 text-[#1f7a4c]" />
                  Process Guide
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenUrgencyReport();
                  }}
                  className="touch-target inline-flex items-center gap-1.5 rounded-full border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e9e5dc] dark:border-slate-700 dark:bg-slate-800"
                >
                  <FileBarChart2 className="h-3.5 w-3.5 text-[#c25e00]" />
                  Urgency Report
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenMomMeds();
                  }}
                  className="touch-target inline-flex items-center gap-1.5 rounded-full border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e9e5dc] dark:border-slate-700 dark:bg-slate-800"
                >
                  <Pill className="h-3.5 w-3.5 text-[#b91c1c]" />
                  Mom Medication
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenChangeReport();
                  }}
                  className="touch-target inline-flex items-center gap-1.5 rounded-full border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e9e5dc] dark:border-slate-700 dark:bg-slate-800"
                >
                  <FileBarChart2 className="h-3.5 w-3.5 text-[#1f7a4c]" />
                  Client Change Report
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenHistory();
                  }}
                  className="touch-target inline-flex items-center gap-1.5 rounded-full border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e9e5dc] dark:border-slate-700 dark:bg-slate-800"
                >
                  <History className="h-3.5 w-3.5 text-[#6b675e]" />
                  History
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenDataStore();
                  }}
                  className="touch-target inline-flex items-center gap-1.5 rounded-full border border-[#dcd8ce] bg-[#faf8f4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e9e5dc] dark:border-slate-700 dark:bg-slate-800"
                >
                  <Database className="h-3.5 w-3.5 text-[#1f7a4c]" />
                  Data Store &amp; Backups
                </button>
              </div>
            </div>
          </div>
        )}
      </header>
    </div>
  );
};
