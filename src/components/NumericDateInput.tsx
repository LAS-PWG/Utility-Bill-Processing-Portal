import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, X } from 'lucide-react';
import {
  formatDateInputMmDdYyyy,
  getTodayIsoDate,
  isValidDateInput,
  parseDateInputToIso,
  stepIsoDateDays,
} from '../utils/billingUi';

interface NumericDateInputProps {
  id?: string;
  value: string;
  onChange: (isoOrValue: string) => void;
  placeholder?: string;
  className?: string;
  required?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  title?: string;
  /** Hide the inline calendar picker icon (default: false) */
  hidePicker?: boolean;
  /** Hide the inline clear (X) icon (default: false) */
  hideClear?: boolean;
  /** Optional explicit tabIndex for the text input (e.g. -1 to skip in Tab order) */
  tabIndex?: number;
  /** Optional ref forwarded to the underlying text input */
  inputRef?: React.Ref<HTMLInputElement>;
  /** Automatically select all text when focused (speeds up Tab-driven date entry) */
  selectOnFocus?: boolean;
}

const WRAPPER_TOKEN_RE =
  /^(?:[a-z0-9-]+:)?(?:w-|min-w-|max-w-|m-|mt-|mb-|ml-|mr-|mx-|my-|flex-|grow|shrink|basis-|col-span-|self-|justify-self-|order-)/;

const PR_TOKEN_RE = /^(?:[a-z0-9-]+:)?pr-/;

function splitWrapperAndInputClasses(className: string): {
  wrapperClasses: string;
  inputClasses: string;
  isCompact: boolean;
} {
  const tokens = className.trim().split(/\s+/).filter(Boolean);
  const wrapper: string[] = [];
  const input: string[] = [];
  let hasWidth = false;

  for (const token of tokens) {
    if (WRAPPER_TOKEN_RE.test(token)) {
      wrapper.push(token);
      if (/^(?:[a-z0-9-]+:)?(?:w-|flex-1|grow)/.test(token)) {
        hasWidth = true;
      }
    } else if (!PR_TOKEN_RE.test(token)) {
      input.push(token);
    }
  }

  if (!hasWidth) {
    wrapper.push('w-full');
  }

  const isCompact = tokens.some((t) =>
    /^(?:text-\[10|text-\[11|py-0\.5|px-1\.5|w-28|w-32|w-\[13\dpx\]|w-\[14\dpx\])$/.test(t)
  );

  return {
    wrapperClasses: wrapper.join(' '),
    inputClasses: input.join(' '),
    isCompact,
  };
}

/**
 * Formats newly typed digits into `MM-DD-YYYY` live without fighting backspace or manual separators.
 */
function autoFormatDateDraft(raw: string, prevDraft: string): string {
  // Never reformat while deleting characters
  if (raw.length <= prevDraft.length) return raw;

  const trimmed = raw.trim();

  // Pasted canonical ISO (YYYY-MM-DD) or 8-digit YYYYMMDD -> immediately display MM-DD-YYYY
  if (
    (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(trimmed) ||
      (/^(?:19|20)\d{6}$/.test(trimmed) && trimmed.length === 8)) &&
    isValidDateInput(trimmed)
  ) {
    return formatDateInputMmDdYyyy(trimmed);
  }

  // Only auto-dash pure digits / digits-with-dashes
  if (!/^[\d-]+$/.test(raw)) return raw;

  // Respect manual single-digit month separator (e.g. "3-", "3-5", "3-5-26")
  if (/^\d-\d*(?:-\d*)?$/.test(raw)) return raw;

  const digits = raw.replace(/\D/g, '');
  if (digits.length <= 2) return raw;
  if (digits.length <= 4) {
    return `${digits.slice(0, 2)}-${digits.slice(2)}`;
  }
  return `${digits.slice(0, 2)}-${digits.slice(2, 4)}-${digits.slice(4, 8)}`;
}

/**
 * Ergonomic `MM-DD-YYYY` date input used across the entire portal.
 *
 * Input conveniences:
 * - Auto-formats digits as you type (`12202026` → `12-20-2026`)
 * - Accepts shorthand: `MMDD` (`1220`), `M/D` (`3/5`), `MMDDYY` (`122026`), `MM/DD/YYYY`, `YYYY-MM-DD`, or `t`/`today`
 * - Keyboard shortcuts: `T` (fills Today), `↑` / `↓` (step ±1 day), `Enter` (normalize immediately), `Esc` (revert invalid)
 * - Built-in inline Clear (`×`) and native Calendar picker button synced to canonical `YYYY-MM-DD`
 */
export const NumericDateInput: React.FC<NumericDateInputProps> = ({
  id,
  value,
  onChange,
  placeholder = 'MM-DD-YYYY',
  className = '',
  required,
  disabled,
  'aria-label': ariaLabel,
  title,
  hidePicker = false,
  hideClear = false,
  tabIndex,
  inputRef,
  selectOnFocus = false,
}) => {
  const [draft, setDraft] = useState<string>(() => formatDateInputMmDdYyyy(value));
  const [focused, setFocused] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const textInputRef = useRef<HTMLInputElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);

  const assignInputRef = (node: HTMLInputElement | null) => {
    textInputRef.current = node;
    if (typeof inputRef === 'function') {
      inputRef(node);
    } else if (inputRef && 'current' in inputRef) {
      (inputRef as React.MutableRefObject<HTMLInputElement | null>).current = node;
    }
  };

  useEffect(() => {
    if (!focused) {
      setDraft(formatDateInputMmDdYyyy(value));
      setInvalid(false);
    }
  }, [value, focused]);

  const { wrapperClasses, inputClasses, isCompact } = useMemo(
    () => splitWrapperAndInputClasses(className),
    [className]
  );

  const canonicalIsoForPicker = useMemo(() => {
    const iso = parseDateInputToIso(draft || value);
    return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : '';
  }, [draft, value]);

  const commitDraft = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed) {
      setDraft('');
      setInvalid(false);
      onChange('');
      return;
    }
    if (isValidDateInput(trimmed)) {
      const iso = parseDateInputToIso(trimmed);
      setDraft(formatDateInputMmDdYyyy(iso));
      setInvalid(false);
      onChange(iso);
    } else {
      setInvalid(true);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    const formatted = autoFormatDateDraft(raw, draft);
    setDraft(formatted);
    setInvalid(false);

    const trimmed = formatted.trim();
    if (!trimmed) {
      onChange('');
      return;
    }

    // Emit canonical ISO immediately once a complete 4-digit-year date is present
    if (
      (/^\d{1,2}[-/.\s]\d{1,2}[-/.\s]\d{4}$/.test(trimmed) ||
        /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(trimmed) ||
        /^\d{8}$/.test(trimmed)) &&
      isValidDateInput(trimmed)
    ) {
      onChange(parseDateInputToIso(trimmed));
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;

    // Press "T" when empty or fully selected -> instant Today
    if (
      (e.key === 't' || e.key === 'T') &&
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey
    ) {
      const el = e.currentTarget;
      const isEmptyOrAllSelected =
        !draft.trim() ||
        (el.selectionStart === 0 && el.selectionEnd === draft.length);
      if (isEmptyOrAllSelected) {
        e.preventDefault();
        const today = getTodayIsoDate();
        setDraft(formatDateInputMmDdYyyy(today));
        setInvalid(false);
        onChange(today);
        return;
      }
    }

    // ArrowUp / ArrowDown -> step ±1 day (from Today if blank)
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const stepped = stepIsoDateDays(draft || value, e.key === 'ArrowUp' ? 1 : -1);
      setDraft(formatDateInputMmDdYyyy(stepped));
      setInvalid(false);
      onChange(stepped);
      return;
    }

    // Enter -> commit shorthand (e.g. 1220, 3/5, 122026, t) immediately
    if (e.key === 'Enter' && draft.trim()) {
      commitDraft(draft);
      return;
    }

    // Tab -> commit shorthand immediately before focus moves to the next tab stop
    if (e.key === 'Tab' && draft.trim()) {
      commitDraft(draft);
      return;
    }

    // Escape -> restore previous valid value if currently invalid
    if (e.key === 'Escape' && invalid) {
      e.preventDefault();
      setDraft(formatDateInputMmDdYyyy(value));
      setInvalid(false);
    }
  };

  const handleBlur = () => {
    setFocused(false);
    commitDraft(draft);
  };

  const handleClear = () => {
    if (disabled) return;
    setDraft('');
    setInvalid(false);
    onChange('');
    textInputRef.current?.focus();
  };

  const handleOpenPicker = () => {
    if (disabled) return;
    const picker = pickerRef.current;
    if (!picker) return;
    try {
      const pickerWithShow = picker as HTMLInputElement & { showPicker?: () => void };
      if (typeof pickerWithShow.showPicker === 'function') {
        pickerWithShow.showPicker();
      } else {
        picker.focus();
        picker.click();
      }
    } catch {
      picker.focus();
      picker.click();
    }
  };

  const handlePickerChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const iso = e.target.value;
    if (!iso) {
      setDraft('');
      setInvalid(false);
      onChange('');
      return;
    }
    setDraft(formatDateInputMmDdYyyy(iso));
    setInvalid(false);
    onChange(iso);
  };

  const showClearBtn = !hideClear && !disabled && draft.length > 0;
  const showPickerBtn = !hidePicker && !disabled;

  const rightPadClass =
    showClearBtn && showPickerBtn
      ? isCompact
        ? 'pr-10'
        : 'pr-12'
      : showClearBtn || showPickerBtn
      ? isCompact
        ? 'pr-6'
        : 'pr-7'
      : '';

  const invalidClass = invalid
    ? 'border-rose-400 bg-rose-50/40 focus:border-rose-500 focus:ring-rose-500'
    : '';

  const iconSizeClass = isCompact ? 'h-3 w-3' : 'h-3.5 w-3.5';
  const defaultHint =
    'Type MMDD, MMDDYY, MM-DD-YYYY, press T for Today, ↑/↓ to step ±1 day, or click calendar';

  return (
    <div className={`relative ${wrapperClasses}`}>
      <input
        ref={assignInputRef}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        tabIndex={tabIndex}
        value={draft}
        onFocus={(e) => {
          setFocused(true);
          if (selectOnFocus) {
            e.currentTarget.select();
          }
        }}
        onChange={handleChange}
        onKeyDown={handleKeyDown}
        onBlur={handleBlur}
        placeholder={placeholder}
        required={required}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        title={invalid ? 'Invalid date — try MM-DD-YYYY, MMDD, MMDDYY, or press T for Today' : title || defaultHint}
        className={`w-full ${inputClasses} ${rightPadClass} ${invalidClass}`.trim()}
      />

      {(showClearBtn || showPickerBtn) && (
        <div
          className={`absolute inset-y-0 right-1 flex items-center ${
            isCompact ? 'gap-0.5' : 'gap-0.5'
          }`}
        >
          {showClearBtn && (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleClear}
              title="Clear date"
              aria-label="Clear date"
              className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-slate-200"
            >
              <X className={iconSizeClass} />
            </button>
          )}
          {showPickerBtn && (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleOpenPicker}
              title="Pick from calendar (or press T for Today)"
              aria-label="Open calendar date picker"
              className="rounded p-0.5 text-slate-400 hover:bg-slate-200/70 hover:text-blue-700 dark:text-slate-400 dark:hover:bg-slate-700 dark:hover:text-blue-300"
            >
              <Calendar className={iconSizeClass} />
            </button>
          )}
        </div>
      )}

      {showPickerBtn && (
        <input
          ref={pickerRef}
          type="date"
          tabIndex={-1}
          aria-hidden="true"
          value={canonicalIsoForPicker}
          onChange={handlePickerChange}
          className="pointer-events-none absolute right-0 bottom-0 h-0 w-0 opacity-0"
        />
      )}
    </div>
  );
};
