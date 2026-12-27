import type { Change } from '../../api/types';
import { label } from '../../pipeline/format';
import { HEAD, ROW } from '../../records/table';
import { cx, useMore } from '../../ui';

/** Two entries of the log change nothing in the model: the issue was declined, or became a question. */
const KIND: Record<string, string> = { decline: 'declined', ask_ba: 'question asked' };

const COLS = 'grid-cols-[56px_150px_minmax(0,3fr)_minmax(0,6fr)]';

interface ChangeLogProps {
  changes: Change[];
  /** Component names by id, before and after the pass. */
  names: Map<string, string>;
}

/** The patches of one restructure pass: what kind, on what, why, and which issue each answers. */
export function ChangeLog({ changes, names }: ChangeLogProps) {
  const { shown, more } = useMore(changes, 10);
  return (
    <div>
      <div className="overflow-x-auto">
        <div role="table" aria-label="Change log" className="min-w-[680px]">
          <div role="row" className={cx(HEAD, COLS)}>
            <span role="columnheader">ID</span>
            <span role="columnheader">PATCH</span>
            <span role="columnheader">TARGET</span>
            <span role="columnheader">REASON · ISSUE</span>
          </div>
          {shown.map((c) => (
            <div role="row" key={c.id} className={cx(ROW, COLS)}>
              <span role="cell" className="font-mono text-tag font-medium">{c.id}</span>
              <span role="cell" className="font-mono text-tag">{KIND[c.kind] ?? label(c.kind)}</span>
              <span role="cell" className="font-semibold">{c.subjectIds.map((id) => names.get(id) ?? id).join(' · ') || '–'}</span>
              <span role="cell" className="min-w-0 text-ink-2">
                {c.reason}
                <span className="ml-2 font-mono text-tag text-muted">{c.issueIds.join(' ')}</span>
              </span>
            </div>
          ))}
        </div>
      </div>
      {more}
    </div>
  );
}
