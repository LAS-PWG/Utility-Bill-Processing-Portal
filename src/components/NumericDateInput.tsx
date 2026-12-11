import React, { useEffect, useState } from 'react';
import { formatDateInputMmDdYyyy, parseDateInputToIso } from '../utils/billingUi';

interface NumericDateInputProps {
  id?: string;
  value: string;
  onChange: (isoOrValue: string) => void;
  placeholder?: string;
  className?: string;
  required?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
}

/**
 * Consistent `MM-DD-YYYY` numeric date input across the portal.
 * Displays and accepts `MM-DD-YYYY` (plus `MM/DD/YYYY`, `MMDDYYYY`, `YYYY-MM-DD`),
 * and emits canonical `YYYY-MM-DD` to state/storage so sorting and sheet writes stay consistent.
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
}) => {
  const [draft, setDraft] = useState<string>(() => formatDateInputMmDdYyyy(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(formatDateInputMmDdYyyy(value));
    }
  }, [value, focused]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value;
    setDraft(raw);
    const trimmed = raw.trim();
    if (!trimmed) {
      onChange('');
      return;
    }
    // Emit canonical ISO immediately when a full recognizable date is entered
    if (
      /^\d{1,2}[-/]\d{1,2}[-/]\d{4}$/.test(trimmed) ||
      /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(trimmed) ||
      /^\d{8}$/.test(trimmed)
    ) {
      onChange(parseDateInputToIso(trimmed));
    }
  };

  const handleBlur = () => {
    setFocused(false);
    const trimmed = draft.trim();
    if (!trimmed) {
      setDraft('');
      onChange('');
      return;
    }
    const iso = parseDateInputToIso(trimmed);
    const formatted = formatDateInputMmDdYyyy(iso);
    setDraft(formatted);
    onChange(iso);
  };

  return (
    <input
      id={id}
      type="text"
      inputMode="numeric"
      value={draft}
      onFocus={() => setFocused(true)}
      onChange={handleChange}
      onBlur={handleBlur}
      placeholder={placeholder}
      required={required}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className}
    />
  );
};
