import { Button, Sheet } from '../../ui';
import { AskFirst } from './AskFirst';
import type { FormDraft } from './form-draft';
import { fieldId, type Problem, thingsToDo } from './problems';
import { goTo } from './useFocusNext';

interface FormSideProps {
  draft: FormDraft;
  problems: Problem[];
  onClose: () => void;
  onDiscard: () => void;
}

/** Beside the form, and in view while it scrolls: what it is, and what it still needs, each a way to its field. */
export function FormSide({ draft, problems, onClose, onDiscard }: FormSideProps) {
  const open = thingsToDo(problems);
  return (
    <div className="grid min-w-0 gap-3.5 lg:sticky lg:top-[18px]">
      <Sheet className="grid gap-2 p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id={fieldId.top} tabIndex={-1} className="m-0 text-lead font-semibold">New input: {draft.origin}</h2>
          <div className="flex gap-2">
            <Button size="sm" variant="quiet" onClick={onClose}>Close</Button>
            <AskFirst question="Discard what you typed?" onConfirm={onDiscard}>Discard</AskFirst>
          </div>
        </div>
        <p className="m-0 text-ink-2">Fill in what you know. A blank field is recorded as not given. What you type stays in this browser tab, also after a reload or when you close the form.</p>
        {draft.left.length > 0 && (
          <div className="border-l-2 border-wait pl-2.5">
            <p className="m-0 font-semibold">The form has no place for these. Put what they say where it belongs:</p>
            <ul className="m-0 mt-1 grid max-h-[30vh] list-none gap-1 overflow-auto p-0 font-mono text-meta text-ink-2">{draft.left.map((l, i) => <li key={i} className="break-words">{l}</li>)}</ul>
          </div>
        )}
      </Sheet>
      <Sheet strip={['Still needed', String(open.length)]}>
        {open.length === 0 ? <p className="m-0 px-3.5 py-3 text-ink-2">Nothing. Check it to see the preview.</p> : (
          <ul className="m-0 max-h-[46vh] list-none overflow-auto p-0">
            {open.map((p) => (
              <li key={p.field} className="border-b border-line-2 last:border-b-0">
                <button type="button" onClick={() => goTo(p.field)} className="block w-full border-0 bg-sheet px-3.5 py-2 text-left hover:bg-wash focus-visible:outline-offset-[-2px]">
                  <span className="font-semibold">{p.where}.</span> <span className={p.wrong ? 'text-bad' : 'text-ink-2'}>{p.todo}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
    </div>
  );
}
