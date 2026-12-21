import React, { useEffect, useState } from 'react';
import { Cloud, CloudUpload, DownloadCloud, KeyRound, LogIn, LogOut, ShieldCheck } from 'lucide-react';
import type { User } from 'firebase/auth';
import { useApp } from '../../context/AppContext.tsx';
import { exportAdminTransfer, fetchSpendingData, importAdminTransfer } from '../../services/api.ts';
import {
  clearRuntimeFirebaseConfig,
  getSavedFirebaseConfig,
  saveRuntimeFirebaseConfig,
  signInCloudWithEmail,
  signInCloudWithGoogle,
  signOutCloud,
  subscribeFirebaseAuth,
  type FirebaseWebConfig,
} from '../../services/firebaseClient.ts';
import { firestoreFetchClientWorkspace, firestoreFetchAllAdminMonths, firestorePushLocalTransfer } from '../../services/firestoreSync.ts';

export const CloudAuthPanel: React.FC<{ onAuthenticated?: () => void }> = ({ onAuthenticated }) => {
  const { currentUser, syncLatest, pushToast, diagnostics } = useApp();
  const [fbUser, setFbUser] = useState<User | null>(null);
  const [savedCfg, setSavedCfg] = useState<FirebaseWebConfig | null>(() => getSavedFirebaseConfig());
  const [showConfigForm, setShowConfigForm] = useState(!savedCfg);
  const [configJsonText, setConfigJsonText] = useState('');
  const [email, setEmail] = useState(currentUser || 'dglanville@gmail.com');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    return subscribeFirebaseAuth((u) => {
      setFbUser(u);
      if (u && onAuthenticated) onAuthenticated();
    });
  }, [onAuthenticated]);

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      // Accept either strict JSON or JS object snippet from Firebase Console
      const cleaned = configJsonText
        .trim()
        .replace(/^const\s+firebaseConfig\s*=\s*/, '')
        .replace(/;$/, '')
        .replace(/([{,]\s*)([a-zA-Z0-9_]+)\s*:/g, '$1"$2":')
        .replace(/'/g, '"');
      const parsed = JSON.parse(cleaned);
      if (!parsed.apiKey || !parsed.projectId || !parsed.appId) {
        throw new Error('Config must include apiKey, projectId, and appId.');
      }
      await saveRuntimeFirebaseConfig(parsed);
      setSavedCfg(parsed);
      setShowConfigForm(false);
      pushToast({ tone: 'success', title: 'Saved Firebase config', detail: `Project: ${parsed.projectId}` });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid Firebase config JSON.');
    }
  };

  const handleGoogleSignIn = async () => {
    setBusy(true);
    setError(null);
    try {
      const user = await signInCloudWithGoogle();
      pushToast({ tone: 'success', title: 'Signed in to Firebase', detail: user.email || '' });
      await syncLatest();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Google sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const user = await signInCloudWithEmail(email, password);
      pushToast({ tone: 'success', title: 'Signed in to Firebase', detail: user.email || '' });
      setPassword('');
      await syncLatest();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Email sign-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handlePushLocalToFirestore = async () => {
    setBusy(true);
    setError(null);
    try {
      const transfer = await exportAdminTransfer();
      const spending = await fetchSpendingData(transfer?.state?.billMonth || '2026-12', 'all').catch(() => null);
      const res = await firestorePushLocalTransfer(
        transfer,
        fbUser?.email || currentUser,
        spending
          ? {
              transactions: spending.transactions,
              categories: spending.categories,
              overrides: spending.overrides,
              spendingPlan: spending.spendingPlan,
            }
          : undefined
      );
      pushToast({
        tone: 'success',
        title: 'Pushed local SQLite → Firebase Firestore',
        detail: `${res.monthCount} monthly budgets & ${res.spendingRowCount ?? 0} bank transactions synced to cloud.`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to push local state to Firestore.');
    } finally {
      setBusy(false);
    }
  };

  const handlePullFirestoreToLocal = async () => {
    setBusy(true);
    setError(null);
    try {
      const [adminWs, monthlyBudgets] = await Promise.all([
        firestoreFetchClientWorkspace('admin'),
        firestoreFetchAllAdminMonths(),
      ]);
      const transfer = {
        format: 'firestore-pull-v2',
        schemaVersion: 2,
        state: {
          ...adminWs.state,
          monthlyBudgets,
        },
      };
      const res = await importAdminTransfer(transfer, fbUser?.email || currentUser);
      pushToast({
        tone: 'success',
        title: 'Pulled Firebase Firestore → Local SQLite',
        detail: `Imported ${res.monthCount} months (${res.billCount} bills). Rollback: ${res.rollbackBackupId}`,
      });
      await syncLatest();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to pull Firestore data.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#e3dfd4] bg-[#efece4] p-3.5 text-xs dark:border-slate-700 dark:bg-slate-800/60">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-bold text-sm">
            <Cloud className="h-4 w-4 text-[#1f7a4c]" />
            <span>Firebase Cloud Sync ({savedCfg?.projectId || 'Not configured'})</span>
          </div>
          {savedCfg && (
            <button
              type="button"
              onClick={() => setShowConfigForm((s) => !s)}
              className="text-xs font-semibold text-[#1f7a4c] underline"
            >
              {showConfigForm ? 'Hide Config' : 'Edit Config'}
            </button>
          )}
        </div>
        <p className="mt-1 text-[#6b675e] dark:text-slate-400">
          Enables live mobile &amp; away-from-home access via GitHub Pages using Firebase Auth + Firestore rules without placing private data in the GitHub repo.
        </p>
      </div>

      {showConfigForm && (
        <form onSubmit={handleSaveConfig} className="space-y-2.5 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] p-3.5 dark:border-slate-700 dark:bg-slate-900">
          <label className="block text-xs font-semibold">
            Paste Firebase Web App Config (`firebaseConfig` JSON from Project Settings → Your Apps):
          </label>
          <textarea
            rows={5}
            required
            value={configJsonText}
            onChange={(e) => setConfigJsonText(e.target.value)}
            placeholder={'{\n  "apiKey": "...",\n  "authDomain": "glanville-issue-tracker.firebaseapp.com",\n  "projectId": "glanville-issue-tracker",\n  "appId": "..."\n}'}
            className="w-full rounded-lg border border-[#dcd8ce] bg-[#f6f4ef] p-2 font-mono text-xs dark:border-slate-700 dark:bg-slate-800"
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" className="touch-target rounded-lg bg-[#1f7a4c] px-4 py-1.5 text-xs font-semibold text-[#faf8f4]">
              Save Firebase Config
            </button>
            {savedCfg && (
              <button
                type="button"
                onClick={async () => {
                  await clearRuntimeFirebaseConfig();
                  setSavedCfg(null);
                }}
                className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-semibold text-rose-700"
              >
                Clear Saved Config
              </button>
            )}
          </div>
        </form>
      )}

      {savedCfg && !fbUser && (
        <div className="space-y-3 rounded-xl border border-[#e3dfd4] bg-[#faf8f4] p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center gap-2 text-sm font-bold">
            <KeyRound className="h-4 w-4 text-[#1f7a4c]" />
            Sign In to Access Firestore
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={handleGoogleSignIn}
            className="touch-target inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#1f7a4c] px-4 py-2.5 text-xs font-semibold text-[#faf8f4] hover:bg-[#17613b] disabled:opacity-50"
          >
            <LogIn className="h-4 w-4" />
            Sign In with Google
          </button>

          <form onSubmit={handleEmailSignIn} className="space-y-2 border-t border-[#e3dfd4] pt-3 dark:border-slate-800">
            <div className="text-[11px] font-medium text-[#6b675e]">Or sign in with Email &amp; Password:</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Email"
                className="rounded-lg border border-[#dcd8ce] bg-[#f6f4ef] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password"
                className="rounded-lg border border-[#dcd8ce] bg-[#f6f4ef] px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
              />
              <button
                type="submit"
                disabled={busy}
                className="touch-target rounded-lg border border-[#dcd8ce] bg-[#efece4] px-3 py-1.5 text-xs font-semibold hover:bg-[#e3dfd4] dark:border-slate-700 dark:bg-slate-800"
              >
                Sign In
              </button>
            </div>
          </form>
        </div>
      )}

      {fbUser && (
        <div className="space-y-3 rounded-xl border border-[#a7f3d0] bg-[#ecfdf5]/70 p-4 dark:border-emerald-800 dark:bg-emerald-950/30">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#065f46] dark:text-emerald-200">
              <ShieldCheck className="h-4 w-4" />
              Signed in as <strong>{fbUser.email}</strong>
            </div>
            <button
              type="button"
              onClick={() => signOutCloud()}
              className="inline-flex items-center gap-1 rounded-lg border border-[#dcd8ce] bg-[#faf8f4] px-2.5 py-1 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              Sign Out
            </button>
          </div>

          {diagnostics.helperAvailable && (
            <div className="flex flex-wrap gap-2 pt-1">
              <button
                type="button"
                disabled={busy}
                onClick={handlePushLocalToFirestore}
                className="touch-target inline-flex items-center gap-1.5 rounded-xl bg-[#1f7a4c] px-3.5 py-2 text-xs font-semibold text-[#faf8f4] hover:bg-[#17613b]"
              >
                <CloudUpload className="h-4 w-4" />
                Push Local SQLite → Firestore
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handlePullFirestoreToLocal}
                className="touch-target inline-flex items-center gap-1.5 rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3.5 py-2 text-xs font-semibold hover:bg-[#efece4] dark:border-slate-700 dark:bg-slate-800"
              >
                <DownloadCloud className="h-4 w-4" />
                Pull Firestore → Local SQLite
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-xs font-medium text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          {error}
        </div>
      )}
    </div>
  );
};
