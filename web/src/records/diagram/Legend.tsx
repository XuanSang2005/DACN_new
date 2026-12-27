import { cx } from '../../ui';
import type { Folded } from './edges';

// What the marks on the drawing mean, under it: the SVG's own legend is not shown (diagram-svg.ts).
// The dependencies without a line are counted by the component they lead to; each count opens their list.

const LINES = [
  { text: 'explicit', className: 'bg-ink' },
  { text: 'inferred', className: 'bg-inferred' },
  { text: 'unknown (?)', className: 'bg-wait' },
];
const LETTERS = [
  { letter: 's', text: 'sync: waits', title: 'The consumer waits for the answer' },
  { letter: 'a', text: 'async: goes on', title: 'The consumer hands the work on and goes on' },
];
const ITEM = 'inline-flex items-center gap-1.5';

interface LegendProps {
  /** The lines carry s and a for their mode. */
  letters: boolean;
  /** The dependencies without a line, by component. */
  folded: Folded[];
  /** How many dependencies the model has. */
  total: number;
  /** Component names by id. */
  names: Map<string, string>;
  /** The component whose dependencies are listed. */
  picked: string | null;
  onPick: (component: string) => void;
}

export function Legend({ letters, folded, total, names, picked, onPick }: LegendProps) {
  const hidden = folded.reduce((n, f) => n + f.ids.length, 0);
  return (
    <div className="flex flex-wrap justify-center gap-x-5 gap-y-1 pt-1 text-meta text-ink-2">
      {hidden > 0 && (
        <span className="flex w-full flex-wrap items-center justify-center gap-x-1.5">
          <span aria-hidden className="h-3 w-[18px] rounded-[2px] border border-rule bg-accent-soft" />
          <span>{hidden} of {total} dependencies not drawn:</span>
          {folded.map((f, i) => (
            <span key={f.to}>
              <button type="button" aria-pressed={picked === f.to} onClick={() => onPick(f.to)}
                className={cx('border-0 bg-transparent p-0 font-semibold underline underline-offset-2 hover:text-accent', picked === f.to ? 'text-accent' : 'text-ink')}>
                {f.ids.length} into {names.get(f.to) ?? f.to}
              </button>
              {i < folded.length - 1 && ','}
            </span>
          ))}
        </span>
      )}
      <span className={ITEM}><span aria-hidden className="size-4 rounded-full bg-wait" />open questions touching the component</span>
      {LINES.map((l) => <span key={l.text} className={ITEM}><span aria-hidden className={cx('h-0.5 w-[18px]', l.className)} />{l.text}</span>)}
      {letters && LETTERS.map((l) => <span key={l.letter} title={l.title} className={ITEM}><b className="font-mono font-semibold text-ink">{l.letter}</b>{l.text}</span>)}
      <span className="hidden text-muted xl:inline">drag to pan · Ctrl/⌘ + scroll to zoom · click a component to filter questions, a line or its number to see the dependency</span>
    </div>
  );
}
