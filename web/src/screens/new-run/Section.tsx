import type { ReactNode } from 'react';
import { Sheet } from '../../ui';

/** A sheet of the form: its title and how much of it is given, and in one line what belongs into it. */
export function Section({ title, state, intro, children }: { title: string; state?: string; intro: string; children: ReactNode }) {
  return (
    <Sheet strip={state === undefined ? [title] : [title, state]} className="min-w-0">
      <p className="m-0 border-b border-line-2 px-3.5 py-2 text-ink-2">{intro}</p>
      {children}
    </Sheet>
  );
}
