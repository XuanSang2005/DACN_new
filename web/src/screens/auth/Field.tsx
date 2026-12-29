import { useState, type InputHTMLAttributes } from 'react';
import { cx, INPUT } from '../../ui';

// A labelled text field with its error under it, a line that says what it is when that is not plain, and the password field
// with a show/hide switch.

interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange'> {
  id: string;
  label: string;
  /** Shown beside the label, e.g. "optional". */
  hint?: string;
  /** Shown under the label: what the field is, and where its value comes from. */
  note?: string;
  error: string | null;
  onValue: (value: string) => void;
}

const Label = ({ id, label, hint }: { id: string; label: string; hint?: string }) => (
  <label htmlFor={id} className="flex items-baseline justify-between gap-2 font-medium text-ink">
    {label}{hint && <span className="font-mono text-tag text-muted">{hint}</span>}
  </label>
);

const FieldError = ({ id, error }: { id: string; error: string | null }) =>
  error ? <p id={`${id}-error`} className="m-0 text-meta text-bad">{error}</p> : null;

export function Field({ id, label, hint, note, error, onValue, className, ...input }: FieldProps) {
  return (
    <div className="grid gap-1.5">
      <Label id={id} label={label} hint={hint} />
      {note && <p id={`${id}-note`} className="m-0 text-meta text-ink-2">{note}</p>}
      <input id={id} {...input} onChange={(e) => onValue(e.target.value)} aria-invalid={error !== null}
        aria-describedby={cx(note && `${id}-note`, error && `${id}-error`) || undefined} className={cx(INPUT, 'h-[42px]', error && '!border-bad', className)} />
      <FieldError id={id} error={error} />
    </div>
  );
}

export function PasswordField({ id, label, hint, error, onValue, ...input }: Omit<FieldProps, 'type' | 'note'>) {
  const [shown, setShown] = useState(false);
  return (
    <div className="grid gap-1.5">
      <Label id={id} label={label} hint={hint} />
      <div className="relative">
        <input id={id} {...input} type={shown ? 'text' : 'password'} onChange={(e) => onValue(e.target.value)} aria-invalid={error !== null}
          aria-describedby={error ? `${id}-error` : undefined} className={cx(INPUT, 'h-[42px] pr-[72px]', error && '!border-bad')} />
        <button type="button" onClick={() => setShown(!shown)} aria-controls={id}
          className="absolute inset-y-px right-px rounded-r-[1px] border-0 border-l border-ink bg-wash px-3 font-mono text-tag uppercase tracking-[0.06em] text-ink-2 hover:bg-hover hover:text-ink focus-visible:outline-offset-[-2px]">
          {shown ? 'Hide' : 'Show'}<span className="sr-only"> password</span>
        </button>
      </div>
      <FieldError id={id} error={error} />
    </div>
  );
}
