import type { ReactNode } from 'react';
import type { Basis } from '../../api/types';
import { BasisMark, Button, cx, TAG } from '../../ui';
import type { ModelEditor } from './useModelEditor';

// The lists of the chosen component: a head with how many records there are and the way to add one, then a row for each.

interface SectionProps {
  /** How many records it lists: `3 operations`. */
  title: string;
  /** The form that adds one: its name (useOpenForm.ts), and what its button does. */
  add: { name: string; label: string };
  editor: ModelEditor;
  children: ReactNode;
}

export const Section = ({ title, add, editor, children }: SectionProps) => (
  <section aria-label={title} className="border-t border-line pt-1.5">
    <div className="flex min-h-control items-center justify-between gap-3">
      <h3 className={cx(TAG, 'm-0 font-normal uppercase')}>{title}</h3>
      {editor.open !== add.name && <OpenButton name={add.name} editor={editor} label={add.label}>+ Add</OpenButton>}
    </div>
    {children}
  </section>
);

/** Opens the form `name`, and has the focus again once it is closed. */
export const OpenButton = ({ name, editor, label, children }: { name: string; editor: ModelEditor; label: string; children: ReactNode }) => (
  <Button size="sm" variant="quiet" data-focus={name} aria-label={label} onClick={() => editor.openForm(name)}>{children}</Button>
);

interface RecordRowProps {
  basis?: Basis;
  /** What the draft did with it: new, changed, moved. */
  mark?: string | undefined;
  /** The quiet line under the text: its sources. */
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}

/** One record: its label, its text with what the draft did to it, and what can be done with it (on a line of its own on a phone). */
export const RecordRow = ({ basis, mark, meta, actions, children }: RecordRowProps) => (
  <li className="grid grid-cols-[10px_minmax(0,1fr)] items-start gap-x-2.5 border-t border-line-2 py-1.5 first:border-t-0 sm:grid-cols-[10px_minmax(0,1fr)_auto]">
    <span className="mt-[11px] flex">{basis && <BasisMark basis={basis} />}</span>
    <div className="min-w-0 pt-[5px]">
      <div>{children}{mark && <span className="ml-2 whitespace-nowrap font-mono text-tag text-accent">{mark}</span>}</div>
      {meta && <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-2">{meta}</div>}
    </div>
    {actions && <span className="flex gap-1.5 max-sm:col-start-2 max-sm:mt-1.5">{actions}</span>}
  </li>
);

/** What a list says while it has nothing. */
export const Nothing = ({ children }: { children: ReactNode }) => <p className="m-0 pb-1 text-ink-2">{children}</p>;
