import { FormEvent, useState } from 'react';
import { Check, Eye, EyeOff, KeyRound } from 'lucide-react';
import { ACCESS_LEVEL_BY_KEY } from '../config/modules';
import { ConfirmDialogState, PortalUser } from '../types/portal';
import { PASSWORD_POLICY_MODE, hashPassword, validatePasswordStrength, verifyPassword } from '../utils/crypto';

interface PasswordChangeViewProps {
  user: PortalUser;
  isForcedRotation: boolean;
  spreadsheetId: string;
  usersSheetName: string;
  onRequestConfirm: (dialog: ConfirmDialogState) => void;
  onSaveNewPassword: (updatedUser: PortalUser) => Promise<void>;
  onCancel?: () => void;
}

export function PasswordChangeView({
  user,
  isForcedRotation,
  spreadsheetId,
  usersSheetName,
  onRequestConfirm,
  onSaveNewPassword,
  onCancel,
}: PasswordChangeViewProps) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPasswords, setShowPasswords] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successNotice, setSuccessNotice] = useState<string | null>(null);
  const [isValidating, setIsValidating] = useState(false);

  const strength = validatePasswordStrength(newPassword);
  const roleLabel = ACCESS_LEVEL_BY_KEY[user.accessLevel]?.label || user.accessLevel;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccessNotice(null);
    setIsValidating(true);

    try {
      if (!isForcedRotation) {
        if (!currentPassword) {
          setError('Enter your current password to authorize this change.');
          return;
        }
        const matchesCurrent = await verifyPassword(currentPassword, user.currentPasswordHash);
        if (!matchesCurrent) {
          setError('Your current password is incorrect.');
          return;
        }
      }

      if (!strength.valid) {
        setError(strength.message);
        return;
      }

      if (newPassword !== confirmPassword) {
        setError('New password and confirmation do not match.');
        return;
      }

      // Prevent reusing the default password on forced rotation or reusing the existing current password
      if (isForcedRotation && user.defaultPasswordHash) {
        const matchesDefault = await verifyPassword(newPassword, user.defaultPasswordHash);
        if (matchesDefault) {
          setError('Your new personal password must be different from the assigned default password.');
          return;
        }
      }

      if (!isForcedRotation && user.currentPasswordHash) {
        const sameAsCurrent = await verifyPassword(newPassword, user.currentPasswordHash);
        if (sameAsCurrent) {
          setError('Choose a new password that differs from your current password.');
          return;
        }
      }

      const newHash = await hashPassword(newPassword);
      const now = new Date().toISOString();

      const updatedUser: PortalUser = {
        ...user,
        currentPasswordHash: newHash,
        updatedAt: now,
        lastLogin: isForcedRotation ? now : user.lastLogin,
      };

      onRequestConfirm({
        title: isForcedRotation ? 'Save New Personal Password' : 'Update Account Password',
        description: isForcedRotation
          ? 'Confirm updating your account in Google Sheets with your new hashed personal password. Once saved, the default password can no longer be used to sign in.'
          : 'Confirm replacing your active password hash in Google Sheets. Your previous password will stop working immediately.',
        details: [
          `Spreadsheet: ${spreadsheetId} / ${usersSheetName}`,
          `Account: ${user.fullName} (${user.username})`,
          `Row updated: #${user.rowIndex} (current_password_hash)`,
        ],
        confirmLabel: 'Save Password Hash',
        tone: 'primary',
        onConfirm: async () => {
          await onSaveNewPassword(updatedUser);
          setCurrentPassword('');
          setNewPassword('');
          setConfirmPassword('');
          if (!isForcedRotation) {
            setSuccessNotice('Your password has been updated and stored securely.');
          }
        },
      });
    } finally {
      setIsValidating(false);
    }
  };

  const requirements =
    PASSWORD_POLICY_MODE === 'testing'
      ? [{ label: 'At least 4 characters (temporary testing mode)', met: strength.checks.minLength }]
      : [
          { label: 'At least 8 characters', met: strength.checks.minLength },
          { label: 'Uppercase letter (A–Z)', met: strength.checks.hasUppercase },
          { label: 'Lowercase letter (a–z)', met: strength.checks.hasLowercase },
          { label: 'Numeric digit (0–9)', met: strength.checks.hasNumber },
          { label: 'Special character (!@#$%)', met: strength.checks.hasSymbol },
        ];

  const formContent = (
    <div className="w-full max-w-lg rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-6 py-5">
        <div className="flex items-center gap-2 text-xs text-slate-500">
          <span>{user.fullName}</span>
          <span aria-hidden="true">·</span>
          <span>{roleLabel}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono">{user.username}</span>
        </div>
        <h1 className="mt-2 text-xl font-semibold tracking-tight text-slate-900">
          {isForcedRotation ? 'Password Change Required' : 'Change Account Password'}
        </h1>
        <p className="mt-1 text-sm leading-relaxed text-slate-600">
          {isForcedRotation
            ? 'You signed in with an assigned default password. Set a personal password now to activate your account; once set, only your personal password will be accepted.'
            : 'Update your personal credentials. Passwords are hashed locally with PBKDF2-SHA256 before writing to the Users sheet.'}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5 px-6 py-6">
        {!isForcedRotation && (
          <div>
            <label htmlFor="pw-current" className="block text-sm font-medium text-slate-700">
              Current Password
            </label>
            <input
              id="pw-current"
              type={showPasswords ? 'text' : 'password'}
              autoComplete="current-password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
            />
          </div>
        )}

        <div>
          <div className="flex items-center justify-between">
            <label htmlFor="pw-new" className="block text-sm font-medium text-slate-700">
              New Password
            </label>
            <button
              type="button"
              onClick={() => setShowPasswords((prev) => !prev)}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              {showPasswords ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {showPasswords ? 'Hide' : 'Show'}
            </button>
          </div>
          <input
            id="pw-new"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
          />
        </div>

        <div>
          <label htmlFor="pw-confirm" className="block text-sm font-medium text-slate-700">
            Confirm New Password
          </label>
          <input
            id="pw-confirm"
            type={showPasswords ? 'text' : 'password'}
            autoComplete="new-password"
            required
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            className="mt-1.5 w-full rounded-md border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-blue-700 focus:outline-none focus:ring-1 focus:ring-blue-700"
          />
        </div>

        <div className="border-t border-slate-100 pt-4">
          <p className="text-xs font-medium text-slate-600">Password requirements</p>
          <ul className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {requirements.map((req) => (
              <li
                key={req.label}
                className={`flex items-center gap-2 text-xs ${
                  req.met ? 'font-medium text-emerald-700' : 'text-slate-500'
                }`}
              >
                <Check className={`h-3.5 w-3.5 shrink-0 ${req.met ? 'opacity-100' : 'opacity-25'}`} />
                <span>{req.label}</span>
              </li>
            ))}
          </ul>
        </div>

        {error && (
          <div
            role="alert"
            className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-800"
          >
            {error}
          </div>
        )}

        {successNotice && (
          <div
            role="status"
            className="rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-sm text-emerald-800"
          >
            {successNotice}
          </div>
        )}

        <div className="flex items-center justify-end gap-3 pt-2">
          {onCancel && (
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              {isForcedRotation ? 'Back to Sign In' : 'Cancel'}
            </button>
          )}
          <button
            type="submit"
            disabled={isValidating}
            className="inline-flex items-center gap-2 rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700 whitespace-nowrap shrink-0"
          >
            <KeyRound className="h-4 w-4" />
            {isForcedRotation ? 'Set Personal Password' : 'Update Password'}
          </button>
        </div>
      </form>
    </div>
  );

  if (isForcedRotation) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4 py-12">
        {formContent}
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1200px] px-6 py-10 lg:px-8">
      <div className="flex justify-center">{formContent}</div>
    </div>
  );
}
