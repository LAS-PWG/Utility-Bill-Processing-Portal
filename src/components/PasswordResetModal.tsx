import { FormEvent, useState } from 'react';
import { Check, Copy, KeyRound, RefreshCw, X } from 'lucide-react';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import {
  generateTemporaryPassword,
  hashPassword,
  validatePasswordStrength,
} from '../utils/crypto';

interface PasswordResetModalProps {
  user: PortalUser | null;
  spreadsheetId: string;
  usersSheetName: string;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onResetPassword: (updatedUser: PortalUser, plainTempPassword: string) => Promise<void>;
  onClose: () => void;
}

export function PasswordResetModal({
  user,
  spreadsheetId,
  usersSheetName,
  onRequestConfirm,
  onResetPassword,
  onClose,
}: PasswordResetModalProps) {
  const [newDefaultPassword, setNewDefaultPassword] = useState(() => generateTemporaryPassword(12));
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!user) return null;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(newDefaultPassword);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    const strength = validatePasswordStrength(newDefaultPassword);
    if (!strength.valid) {
      setError(strength.message);
      return;
    }

    const defaultPasswordHash = await hashPassword(newDefaultPassword);
    const updatedUser: PortalUser = {
      ...user,
      defaultPasswordHash,
      currentPasswordHash: '', // Clears personal password so default password works & forces change
      updatedAt: new Date().toISOString(),
    };

    onRequestConfirm({
      title: 'Reset User Password to Default',
      description:
        'This replaces default_password_hash with a new PBKDF2-SHA256 hash and clears current_password_hash. The user will be required to choose a new personal password on their next sign-in.',
      details: [
        `Spreadsheet: ${spreadsheetId} / ${usersSheetName} (Row #${user.rowIndex})`,
        `Account: ${user.fullName} (${user.username})`,
        'Action: Clear current_password_hash and set new default_password_hash',
      ],
      confirmLabel: 'Reset Password',
      tone: 'danger',
      onConfirm: async () => {
        await onResetPassword(updatedUser, newDefaultPassword);
        onClose();
      },
    });
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reset-pw-title"
    >
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div>
            <h2 id="reset-pw-title" className="text-base font-semibold text-slate-900">
              Reset Password to Default
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              {user.fullName} · <span className="font-mono">{user.username}</span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close password reset modal"
            className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4 px-6 py-5">
          <p className="text-xs leading-relaxed text-slate-600">
            Issuing a new default password clears the user&apos;s current personal password hash.
            Share the temporary password below securely; the portal will require a password change
            immediately after they log in with it.
          </p>

          <div>
            <div className="flex items-center justify-between">
              <label htmlFor="reset-default-pw" className="text-xs font-medium text-slate-700">
                New Default Password
              </label>
              <button
                type="button"
                onClick={() => setNewDefaultPassword(generateTemporaryPassword(12))}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                <RefreshCw className="h-3 w-3" />
                Regenerate
              </button>
            </div>
            <div className="mt-1.5 flex gap-2">
              <input
                id="reset-default-pw"
                type="text"
                required
                value={newDefaultPassword}
                onChange={(e) => setNewDefaultPassword(e.target.value)}
                className="w-full rounded-md border border-slate-300 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-700 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-700"
              />
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
            >
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <KeyRound className="h-4 w-4" />
              Issue Default Password
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
