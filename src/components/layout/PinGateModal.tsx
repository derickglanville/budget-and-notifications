import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { useApp } from '../../context/AppContext.tsx';
import { Modal } from './Modal.tsx';

export const PinGateModal: React.FC = () => {
  const { pinPromptClient, submitPin, cancelPinPrompt } = useApp();
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setChecking(true);
    const ok = await submitPin(pin);
    setChecking(false);
    if (!ok) {
      setError('Incorrect PIN. Please verify and try again.');
    } else {
      setPin('');
    }
  };

  return (
    <Modal
      open={Boolean(pinPromptClient)}
      onClose={() => {
        setPin('');
        setError('');
        cancelPinPrompt();
      }}
      title={`Unlock ${pinPromptClient === 'theodore' ? 'Theodore (Derick)' : 'Admin'} Workspace`}
      subtitle="Client workspace is PIN-protected. Server validates access."
      size="md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
          <Lock className="mt-0.5 h-5 w-5 shrink-0" />
          <div>
            Enter the configured PIN for{' '}
            <span className="font-semibold capitalize">{pinPromptClient}</span>. (Default local dev PIN:{' '}
            <code className="rounded bg-amber-100 px-1 dark:bg-amber-900/60">
              {pinPromptClient === 'theodore' ? '1999' : '2026'}
            </code>
            , configurable via env.)
          </div>
        </div>
        <div>
          <label htmlFor="client-pin-input" className="mb-1 block text-sm font-medium">
            PIN Code
          </label>
          <input
            id="client-pin-input"
            type="password"
            inputMode="numeric"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value)}
            placeholder="Enter PIN..."
            className="w-full rounded-xl border border-[#dcd8ce] bg-[#faf8f4] px-3.5 py-2.5 text-base outline-none focus:border-[#1f7a4c] focus:ring-2 focus:ring-teal-500/20 dark:border-slate-700 dark:bg-slate-800"
          />
          {error && <p className="mt-1.5 text-sm font-medium text-rose-600 dark:text-rose-400">{error}</p>}
        </div>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={cancelPinPrompt}
            className="touch-target rounded-xl border border-[#dcd8ce] px-4 py-2 text-sm font-medium hover:bg-[#edeae2] dark:border-slate-700 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={checking || !pin.trim()}
            className="touch-target rounded-xl bg-[#1f7a4c] px-5 py-2 text-sm font-semibold text-white hover:bg-[#17613b] disabled:opacity-50"
          >
            {checking ? 'Verifying...' : 'Unlock Workspace'}
          </button>
        </div>
      </form>
    </Modal>
  );
};
