import type { CaseBrief } from '../../api/types';
import { Button, cx, INPUT, Sheet, TAG } from '../../ui';
import { downloadJson } from './download';
import { DropZone } from './DropZone';
import { holds } from './form-draft';
import { GivenCard } from './GivenCard';
import { TEMPLATE } from './template';
import type { Candidate } from './useCandidate';
import type { InputFormState } from './useInputForm';

// Where the input of a new run comes from: the form, a dropped .json file, pasted JSON, or a case that is already under
// cases/ (the user's own, or a shared example). A given input also needs the name it will be saved under.

interface SourcePickerProps {
  cases: CaseBrief[];
  candidate: Candidate;
  form: InputFormState;
  /** Why the name of a given input cannot be used; null when it can. */
  nameError: string | null;
}

export function SourcePicker({ cases, candidate, form, nameError }: SourcePickerProps) {
  const { source, invalid, pick, give, paste, setPaste } = candidate;
  const given = invalid !== null || source?.kind === 'given';
  return (
    <Sheet className="grid gap-3 p-3.5">
      {/* The card below has the way back into a form that holds the given input. Leaving the form puts the focus on that way. */}
      {!holds(form.draft, source) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <Button variant="ink" autoFocus={form.draft !== null} onClick={form.open}>{form.draft ? 'Go on in the form' : 'Fill in a form'}</Button>
          <span className="min-w-0 flex-[1_1_200px] text-ink-2">{form.draft ? 'What you typed there is still in it.' : 'Field by field, no JSON needed.'}</span>
        </div>
      )}
      <DropZone onFile={async (f) => give(await f.text(), f.name)} pasting={paste !== null} onTogglePaste={() => setPaste(paste === null ? '' : null)} />
      <p className="m-0 -mt-1.5 text-meta text-ink-2">
        <button type="button" className="border-0 bg-transparent p-0 text-accent underline" onClick={() => downloadJson('requirements-template.json', TEMPLATE)}>Download a template</button>: a small example to put your own system in.
      </p>
      {paste !== null && (
        <div className="grid gap-2">
          <textarea rows={6} aria-label="Structured Solution Architect requirements JSON" placeholder='{ "title": "…", "functional_requirements": [ … ] }'
            value={paste} onChange={(e) => setPaste(e.target.value)} className={cx(INPUT, 'font-mono text-meta')} />
          <div><Button size="sm" variant="ink" disabled={paste.trim() === ''} onClick={() => give(paste, 'Pasted JSON')}>Use this JSON</Button></div>
        </div>
      )}

      <GivenCard candidate={candidate} form={form} nameError={nameError} />

      <div className={TAG}>{given ? 'OR GO BACK TO AN EXISTING CASE' : 'OR USE AN EXISTING CASE'}</div>
      <div role="radiogroup" aria-label="Existing cases" className="-mt-1 grid max-h-[220px] gap-2 overflow-auto">
        {cases.map((c) => <CaseOption key={c.name} item={c} on={!invalid && source?.kind === 'case' && source.name === c.name} onPick={() => pick(c.name)} />)}
        {cases.length === 0 && <span className="text-ink-2">No cases in cases/ yet.</span>}
      </div>
    </Sheet>
  );
}

function CaseOption({ item, on, onPick }: { item: CaseBrief; on: boolean; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onPick}
      className={cx('grid min-h-11 grid-cols-[18px_minmax(0,1fr)_auto] items-center gap-2.5 rounded-[2px] px-3 py-1.5 text-left', on ? 'border-2 border-accent bg-accent-soft' : 'border border-rule bg-sheet hover:border-ink')}>
      <span aria-hidden className={cx('size-3.5 rounded-full bg-sheet', on ? 'border-4 border-accent' : 'border-[1.5px] border-ink')} />
      <span className="flex min-w-0 items-center gap-2">
        <span className="min-w-0 truncate"><b className="font-semibold">{item.name}</b> · {item.title}</span>
        {item.owned === false && <span className="flex-none rounded-[2px] border border-rule px-1 font-mono text-tag uppercase tracking-[0.06em] text-muted">example</span>}
      </span>
      <span className="font-mono text-meta text-ink-2">{item.requirements} req · {item.runs} run{item.runs === 1 ? '' : 's'}</span>
    </button>
  );
}
