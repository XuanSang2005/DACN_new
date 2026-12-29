import { useState, type FormEvent } from 'react';
import { BottomBar } from '../../layout/Page';
import { plural } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { Button, Spinner } from '../../ui';
import { MAX_EDITS } from './draft';
import { FIELD } from './fields';
import { PLACE } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';
import type { Save } from './useSave';

/** The way out of the draft: how much is in it, then why it was changed, then it is saved as the next revision. */
export function SaveBar({ editor, saving }: { editor: ModelEditor; saving: Save }) {
  const { detail } = useRun();
  const [asking, setAsking] = useState(false);
  const n = editor.steps.length;
  const { note } = editor.draft;
  const action = `Save as revision ${editor.revision + 1}`;
  // With a model, a run is running only while the reviewer's comment is made into another revision.
  const wait = detail.state === 'running' ? `Revision ${editor.revision + 1} is being made from a comment. Once it is there, you can take this draft over to it.`
    : editor.open !== null ? 'A form is still open: add it to the draft or cancel it.'
    : editor.elsewhere ? `What you typed ${editor.elsewhere.component ? `on ${editor.elsewhere.component.name}` : 'for a new component'} is not in the draft: add it or cancel it.`
    : n > MAX_EDITS ? `One revision takes at most ${MAX_EDITS} changes.` : null;
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (note.trim() !== '' && !saving.busy) void saving.save();
  };
  const notYet = () => {
    setAsking(false);
    editor.focusOn(PLACE.save);
  };
  const problem = saving.error && (
    <p role="alert" className="m-0 w-full text-bad">
      Nothing was saved. {saving.error}{saving.refused.length > 0 && ' What does not fit is marked in the list of changes.'}
    </p>
  );

  if (asking && n > 0 && wait === null) {
    return (
      <BottomBar>
        {problem}
        <form onSubmit={send} onKeyDown={(e) => { if (e.key === 'Escape' && !e.nativeEvent.isComposing) notYet(); }} className="flex w-full flex-wrap items-center gap-x-3 gap-y-2">
          <label className="flex min-w-0 flex-[1_1_300px] items-center gap-3">
            <span className="flex-none font-semibold">Why?</span>
            <input autoFocus className={FIELD} value={note} maxLength={4000} disabled={saving.busy} placeholder="A sentence that stays with the revision" onChange={(e) => editor.setNote(e.target.value)} />
          </label>
          <Button size="lg" variant="quiet" disabled={saving.busy} onClick={notYet}>Not yet</Button>
          <Button type="submit" size="lg" variant="accent" disabled={saving.busy || note.trim() === ''}>{saving.busy && <Spinner />}{saving.busy ? 'Saving…' : action}</Button>
        </form>
      </BottomBar>
    );
  }
  return (
    <BottomBar>
      {problem}
      <span className="min-w-0 flex-[1_1_240px]">
        <b aria-live="polite" className="font-semibold">{n === 0 ? 'No changes yet.' : `${plural(n, 'change')} in this draft.`}</b>{' '}
        <span className="text-ink-2">{n > 0 && (wait ?? `Not saved yet: revision ${editor.revision} is as it was.`)}</span>
      </span>
      {n > 0 && editor.open === null && editor.elsewhere && <Button size="lg" onClick={editor.goOn}>Open it</Button>}
      <Button size="lg" variant="accent" className="ml-auto" data-focus={PLACE.save} disabled={n === 0 || wait !== null} onClick={() => setAsking(true)}>{action}</Button>
    </BottomBar>
  );
}
