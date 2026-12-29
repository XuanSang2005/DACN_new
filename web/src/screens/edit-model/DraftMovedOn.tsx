import { plural } from '../../pipeline/format';
import { originOf } from '../../pipeline/revisions';
import { useRun } from '../../run/context';
import { useModelAt } from '../../run/files';
import { Button, cx, Sheet } from '../../ui';
import { replay } from './draft';
import { lineOf } from './lines';
import { PLACE } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** A draft made on a revision the run has gone on from: what of it still fits the one of now. Nothing of it is used before the user says so. */
export function DraftMovedOn({ editor }: { editor: ModelEditor }) {
  const { detail } = useRun();
  const { draft, steps, revision, operations } = editor;
  // The words are those of the revision the draft was made on; without it (or while it loads) only the counts are shown.
  const then = useModelAt(draft.base);
  const lines = then ? replay(then, draft.edits).steps : [];
  const fits = steps.length;
  const lost = draft.edits.length - fits;
  const discard = () => {
    editor.forget();
    editor.focusOn(PLACE.panel);
  };
  return (
    <Sheet strip={[`A draft of revision ${draft.base}`, plural(draft.edits.length, 'change')]}>
      <div className="grid justify-items-start gap-3 px-3.5 py-3">
        <p className="m-0">
          You made this draft on revision {draft.base}; the run is now at revision {revision}. {originOf(detail)}
          {lost > 0 && <span className="text-wait"> {fits === 0 ? 'None of the changes fits it any more.' : `${plural(lost, 'change')} no longer ${lost === 1 ? 'fits' : 'fit'} it.`}</span>}
        </p>
        <ol className="m-0 grid list-none gap-1.5 p-0">
          {lines.map((s) => {
            const gone = !steps.some((x) => x.n === s.n);
            return <li key={s.n} className={cx('border-l-2 pl-2.5', gone ? 'border-wait text-ink-2' : 'border-line')}>{lineOf(s, operations).text}{gone && <span className="ml-2 font-mono text-tag text-wait">no longer fits</span>}</li>;
          })}
        </ol>
        <span className="flex flex-wrap gap-2">
          {fits > 0 && <Button variant="accent" onClick={() => editor.change(steps, PLACE.draft)}>{lost > 0 ? `Use the other ${fits} on revision ${revision}` : `Use the draft on revision ${revision}`}</Button>}
          <Button onClick={discard}>Discard the draft</Button>
        </span>
      </div>
    </Sheet>
  );
}
