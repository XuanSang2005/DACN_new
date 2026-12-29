import type { ReactNode } from 'react';
import { cx, INPUT, TAG } from '../../ui';

// A field of the form: its label above it, and under it what is wrong.

/** Scrolled to by the focus, a field keeps its label and its error in view. */
const IN_VIEW = cx(INPUT, 'scroll-my-10');
/** Inputs, selects and the buttons beside them share one height (Button md), so a row of them lines up. */
export const LINE = cx(IN_VIEW, 'h-[38px] py-0');
/** A field that grows with its text, from the height it starts with. */
const GROWS = cx(IN_VIEW, 'max-h-[50vh] resize-y field-sizing-content supports-[field-sizing:content]:resize-none');
export const oneRow = cx(GROWS, 'min-h-[38px]');

interface FieldProps {
  id: string;
  label: string;
  /** Beside the label: what the field is about, or that it is optional. */
  hint?: string;
  error?: string;
  /** The caller draws the error itself (FieldError), where it has more room. */
  errorApart?: boolean;
  className?: string;
}

export const FieldError = ({ id, error }: { id: string; error: string | undefined }) =>
  error ? <p id={`${id}-error`} className="m-0 text-meta text-bad">{error}</p> : null;

/** What the control of a field says about its error. */
export const invalid = (id: string, error: string | undefined) => ({ 'aria-invalid': error !== undefined, 'aria-describedby': error ? `${id}-error` : undefined });

/** The frame of a field; `children` is the control with the id `id`. */
export function Field({ id, label, hint, error, errorApart, className, children }: FieldProps & { children: ReactNode }) {
  return (
    <div className={cx('grid min-w-0 content-start gap-1', className)}>
      <label htmlFor={id} className={TAG}><span className="uppercase">{label}</span>{hint && <span className="tracking-normal"> · {hint}</span>}</label>
      {children}
      {!errorApart && <FieldError id={id} error={error} />}
    </div>
  );
}

interface TextFieldProps extends FieldProps {
  value: string;
  placeholder?: string;
  /** Lines the field starts with; one line takes no line breaks. */
  lines?: 1 | 2 | 3;
  mono?: boolean;
  onValue: (value: string) => void;
}

export function TextField({ value, placeholder, lines = 1, mono, onValue, ...field }: TextFieldProps) {
  const { id, error } = field;
  const look = lines === 1 ? LINE : cx(GROWS, lines === 2 ? 'min-h-[60px]' : 'min-h-[82px]');
  const control = { id, value, placeholder, className: cx(look, mono && 'font-mono', error && '!border-bad'), ...invalid(id, error) };
  return (
    <Field {...field}>
      {lines === 1
        ? <input type="text" autoComplete="off" {...control} onChange={(e) => onValue(e.target.value)} />
        : <textarea rows={lines} {...control} onChange={(e) => onValue(e.target.value)} />}
    </Field>
  );
}
