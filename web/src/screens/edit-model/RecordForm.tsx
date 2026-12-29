import type { FormEvent, KeyboardEvent, ReactNode } from 'react';
import { Button } from '../../ui';

interface RecordFormProps {
  /** Names the form for assistive technology. */
  label: string;
  /** Everything it needs is filled in. */
  ready: boolean;
  onAdd: () => void;
  onCancel: () => void;
  /** What else can be done with the record, at the end of the buttons. */
  aside?: ReactNode;
  children: ReactNode;
}

/** The form of one record, in the place of its row and as wide as the sheet. Escape leaves the record as it was. */
export function RecordForm({ label, ready, onAdd, onCancel, aside, children }: RecordFormProps) {
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready) onAdd();
  };
  // Escape also ends a word that is being composed (Vietnamese, for one): that is not for the form.
  const key = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) onCancel();
  };
  return (
    <form aria-label={label} onSubmit={submit} onKeyDown={key} className="-mx-[18px] my-1 grid gap-3 border-y border-line bg-wash px-[18px] py-3">
      {children}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" variant="accent" disabled={!ready}>Add to draft</Button>
        <Button size="sm" variant="quiet" onClick={onCancel}>Cancel</Button>
        {aside && <span className="ml-auto">{aside}</span>}
      </div>
    </form>
  );
}
