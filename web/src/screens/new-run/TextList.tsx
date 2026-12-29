import type { ReactNode } from 'react';
import { Button, cx, TAG } from '../../ui';
import { FieldError, invalid, oneRow } from './Field';
import { add, onKey, onPaste, type Step, take } from './text-list';
import { useFocusNext } from './useFocusNext';

interface TextListProps {
  /** The fields are `${id}-0`, `${id}-1`, … */
  id: string;
  label: string;
  hint?: string;
  /** One entry, as its field and its buttons call it. */
  entry: string;
  items: string[];
  placeholder?: string;
  errors: ReadonlyMap<string, string>;
  /** The first field is there from the start; else a list without entries is only its button. */
  open?: boolean;
  /** More buttons beside the one that adds an entry. */
  actions?: ReactNode;
  onItems: (items: string[]) => void;
}

/** A list of texts, one field each and numbered. Enter goes on to the next, Backspace takes a blank one out (text-list.ts). */
export function TextList({ id, label, hint, entry, items, placeholder, errors, open, actions, onItems }: TextListProps) {
  const focusNext = useFocusNext();
  const shown = open && items.length === 0 ? [''] : items;
  const go = ({ items: next, focus }: Step) => {
    focusNext(focus === null ? `${id}-add` : `${id}-${focus}`);
    onItems(next);
  };
  return (
    <div role="group" aria-label={label} className="grid min-w-0 content-start gap-1.5">
      {shown.length > 0 && <span aria-hidden className={cx(TAG, '-mb-0.5')}><span className="uppercase">{label}</span>{hint && <span className="tracking-normal"> · {hint}</span>}</span>}
      {shown.map((text, i) => {
        const field = `${id}-${i}`;
        const error = errors.get(field);
        const start = open && shown.length === 1 && text === '';
        return (
          <div key={i} className="grid gap-1">
            <div className={cx('grid gap-1.5', start ? 'grid-cols-[18px_minmax(0,1fr)]' : 'grid-cols-[18px_minmax(0,1fr)_38px]')}>
              <label htmlFor={field} className="pt-3 font-mono text-tag text-muted">{i + 1}<span className="sr-only"> {entry}</span></label>
              <textarea id={field} rows={1} value={text} placeholder={i === 0 ? placeholder : undefined} className={cx(oneRow, error && '!border-bad')} {...invalid(field, error)}
                onChange={(e) => onItems(shown.map((t, k) => (k === i ? e.target.value : t)))}
                onKeyDown={(e) => {
                  const step = onKey(shown, i, { key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing });
                  if (!step) return;
                  e.preventDefault();
                  go(step);
                }}
                onPaste={(e) => {
                  const step = onPaste(shown, i, e.clipboardData.getData('text'));
                  if (!step) return;
                  e.preventDefault();
                  go(step);
                }} />
              {!start && (
                <Button variant="quiet" className="!px-0" aria-label={`Remove ${entry} ${i + 1}`} onClick={() => go(take(shown, i))}><span aria-hidden>✕</span></Button>
              )}
            </div>
            {error && <div className="pl-6"><FieldError id={field} error={error} /></div>}
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" id={`${id}-add`} onClick={() => go(add(shown))}>+ Add {entry}</Button>
        {actions}
      </div>
    </div>
  );
}
