import type { ReactNode } from 'react';
import { cx, TAG } from './cx';

// The surfaces records are drawn on.

interface SheetProps {
  /** An ink strip across the top with a label on each side. */
  strip?: [ReactNode, ReactNode?];
  className?: string;
  children: ReactNode;
}

/** A white sheet on the paper: ink border, hard shadow. */
export function Sheet({ strip, className, children }: SheetProps) {
  return (
    <section className={cx('rounded-[3px] border-[1.5px] border-ink bg-sheet shadow-sheet', className)}>
      {strip && (
        <div className="flex items-center justify-between gap-3 bg-ink px-3.5 py-1.5 font-mono text-tag uppercase tracking-[0.07em] text-white">
          <span className="min-w-0 truncate">{strip[0]}</span>
          {strip[1] && <span className="max-w-4/5 flex-none text-right wrap-anywhere">{strip[1]}</span>}
        </div>
      )}
      {children}
    </section>
  );
}

export interface Cell { label: string; value: ReactNode; tone?: 'wait' | 'muted' }
/** As many cells of at least 150 px as fit; a caller whose count is known can pass even rows instead (`cols`). */
const AUTO_COLS = 'grid-cols-[repeat(auto-fit,minmax(min(150px,100%),1fr))]';
const CELL_TONE = { wait: 'text-wait', muted: 'text-ink-2' };

/**
 * The title block of a drawing: labelled cells on a heavy frame. Each cell draws its own right and bottom rule
 * (the frame clips the outer ones), so a row the cells do not fill stays blank instead of ink.
 */
export function Cells({ items, cols = AUTO_COLS, className }: { items: Cell[]; cols?: string; className?: string }) {
  return (
    <div className={cx('flex-none overflow-hidden border-[1.5px] border-ink bg-sheet', className)}>
      <dl className={cx('-mb-px -mr-px mt-0 ml-0 grid', cols)}>
        {items.map((c) => (
          <div key={c.label} className="min-w-0 border-b border-r border-ink bg-sheet px-3 pb-[7px] pt-1.5">
            <dt className={TAG}>{c.label}</dt>
            <dd className={cx('m-0 font-semibold', c.tone ? CELL_TONE[c.tone] : 'text-ink')}>{c.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export const Empty = ({ children }: { children: ReactNode }) => (
  <div className="flex items-center justify-center gap-2.5 rounded-[3px] border-[1.5px] border-dashed border-rule bg-sheet/60 p-8 text-center text-ink-2">
    {children}
  </div>
);
