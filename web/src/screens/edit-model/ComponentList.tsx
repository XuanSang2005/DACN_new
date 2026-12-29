import { ComponentRow } from '../../records/ComponentsBrowser';
import { Button, cx, Sheet, TAG } from '../../ui';
import { COLUMN } from './ComponentPanel';
import { FIELD, shownId } from './fields';
import { ADD } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** The components with the draft applied, to choose from: a list beside the chosen one, on a phone a select above it. */
export function ComponentList({ editor }: { editor: ModelEditor }) {
  const { components } = editor.model;
  const adding = editor.open === ADD.component;
  const chosen = adding ? null : editor.current?.id;
  return (
    <>
      <div className="flex items-end gap-2 md:hidden">
        <label className="grid min-w-0 flex-1 gap-1">
          <span className={TAG}>COMPONENT</span>
          <select className={FIELD} value={chosen ?? ''} onChange={(e) => editor.pick(e.target.value)}>
            {adding && <option value="">New component</option>}
            {components.map((c) => <option key={c.id} value={c.id}>{shownId(c.id)} · {c.name}{editor.marks.get(c.id) === 'changed' ? ' (changed)' : ''}</option>)}
          </select>
        </label>
        <Button data-focus={ADD.component} aria-label="Add a component" disabled={adding} onClick={() => editor.openForm(ADD.component)}>+ Add</Button>
      </div>
      {/* Beside a long component it stays in view: on its own scroll on a wide window, stuck to the top on a middling one. */}
      <Sheet strip={['Components', String(components.length)]} className={cx(COLUMN, 'max-md:hidden md:max-xl:sticky md:max-xl:top-0 md:max-xl:max-h-[calc(100dvh-330px)] md:max-xl:self-start')}>
        <ul className="m-0 min-h-0 flex-1 list-none overflow-y-auto p-0">
          {components.map((c) => (
            <li key={c.id} className="border-b border-line-2">
              <ComponentRow component={c} shownId={shownId(c.id)} mark={editor.marks.get(c.id) === 'changed' ? 'changed' : undefined} on={c.id === chosen} onPick={() => editor.pick(c.id)} />
            </li>
          ))}
        </ul>
        <div className="flex-none border-t border-line px-[18px] py-2.5">
          <Button size="sm" variant="quiet" className="w-full" data-focus={ADD.component} disabled={adding} onClick={() => editor.openForm(ADD.component)}>+ Add a component</Button>
        </div>
      </Sheet>
    </>
  );
}
