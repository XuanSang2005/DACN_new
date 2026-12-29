import { plural } from '../../pipeline/format';
import { Button, cx, Sheet } from '../../ui';
import { COLUMN } from './ComponentPanel';
import type { Step } from './draft';
import { lineOf, type Refusal } from './lines';
import { PLACE } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** Everything the draft changes, in words and in order, each with its undo; what the server had against a change stands under it. */
export function DraftList({ editor, refused }: { editor: ModelEditor; refused: Refusal[] }) {
  const { steps, revision } = editor;
  return (
    <Sheet strip={['Changes in this draft', String(steps.length)]} className={cx(COLUMN, 'md:col-span-2 xl:col-span-1')}>
      <div tabIndex={-1} data-focus={PLACE.draft} role="group" aria-label="Changes in this draft" className="min-h-0 outline-none xl:overflow-y-auto">
        {steps.length === 0
          ? <p className="m-0 px-3.5 py-3 text-ink-2">Nothing yet. What you change is listed here, and undone here, until you save it as revision {revision + 1}. The draft stays in this browser tab.</p>
          : <ol className="m-0 list-none p-0">{steps.map((s, i) => <Item key={s.n} editor={editor} step={s} place={i + 1} against={refused.filter((r) => r.n === s.n).map((r) => r.message)} />)}</ol>}
      </div>
    </Sheet>
  );
}

function Item({ editor, step, place, against }: { editor: ModelEditor; step: Step; place: number; against: string[] }) {
  const { text, more } = lineOf(step, editor.operations);
  return (
    <li className={cx('grid grid-cols-[18px_minmax(0,1fr)_auto] items-start gap-x-2 border-b border-line-2 px-3.5 py-2', against.length > 0 && 'bg-bad-soft')}>
      <span className="pt-[7px] font-mono text-tag text-muted">{place}</span>
      <div className="min-w-0 pt-[5px] wrap-anywhere">
        {text}
        {more && <span className="mt-0.5 block text-meta text-ink-2">{more}</span>}
        {against.map((message) => <span key={message} role="alert" className="mt-1 block text-bad">{message}</span>)}
      </div>
      <Button size="sm" variant="quiet" aria-label={`Undo: ${text}`} onClick={() => editor.takeBack(step.n)}>Undo</Button>
      {editor.asking?.n === step.n && <AskFirst editor={editor} n={step.n} also={editor.asking.also.map((e) => e.n)} />}
    </li>
  );
}

/** Before an undo that takes later changes along: which ones. */
function AskFirst({ editor, n, also }: { editor: ModelEditor; n: number; also: number[] }) {
  return (
    <div role="group" aria-label="Confirm the undo" className="col-span-full mt-2 grid gap-2 border border-wait bg-wait-soft px-2.5 py-2 text-meta">
      <span>{plural(also.length, 'later change stands', 'later changes stand')} on this one and would be undone with it:</span>
      <ul className="m-0 grid list-disc gap-0.5 pl-4">
        {editor.steps.filter((s) => also.includes(s.n)).map((s) => <li key={s.n}>{lineOf(s, editor.operations).text}</li>)}
      </ul>
      <span className="flex flex-wrap gap-2">
        <Button autoFocus size="sm" variant="accent" onClick={() => editor.takeBack(n, true)}>Undo all {also.length + 1}</Button>
        <Button size="sm" variant="quiet" onClick={editor.dontTakeBack}>Keep them</Button>
      </span>
    </div>
  );
}
