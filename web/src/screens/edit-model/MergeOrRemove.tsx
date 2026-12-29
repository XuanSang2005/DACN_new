import { useState } from 'react';
import type { Component } from '../../api/types';
import { plural } from '../../pipeline/format';
import { Button, cx, TAG } from '../../ui';
import { operationsOf } from './apply';
import { put } from './draft';
import { ownEdit } from './edits';
import { FIELD, shownId } from './fields';
import { PLACE } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** The two ways to be rid of a component: into another one with everything it holds, or gone, which takes that it holds no operation. */
export function MergeOrRemove({ editor, component }: { editor: ModelEditor; component: Component }) {
  const { base, steps, model } = editor;
  const [into, setInto] = useState('');
  const others = model.components.filter((c) => c.id !== component.id && c.kind === component.kind);
  const held = operationsOf(component).length;
  const own = ownEdit(steps, component.id);
  const merge = () => {
    editor.change(put(base, steps, { op: 'merge_component', componentId: component.id, into }), PLACE.panel);
    editor.pick(into);
  };
  const remove = () => editor.change(put(base, steps, { op: 'remove_component', componentId: component.id }), PLACE.panel);
  return (
    <section aria-label="Merge or remove" className="grid gap-2 border-t border-line pt-3">
      <h3 className={cx(TAG, 'm-0 font-normal uppercase')}>Merge or remove</h3>
      {others.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
          <select aria-label={`Merge ${component.name} into`} className={FIELD} value={into} onChange={(e) => setInto(e.target.value)}>
            <option value="">Merge into…</option>
            {others.map((c) => <option key={c.id} value={c.id}>{shownId(c.id)} · {c.name}</option>)}
          </select>
          <Button disabled={into === ''} onClick={merge}>Merge</Button>
        </div>
      )}
      {others.length > 0 && <p className="m-0 text-meta text-ink-2">Its operations, responsibilities and dependencies go to the other one. A dependency between the two, or one the other has already, is dropped.</p>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line-2 pt-2.5">
        {own
          ? <Button size="sm" onClick={() => editor.takeBack(own.n)}>Take it out again</Button>
          : <Button size="sm" disabled={held > 0} onClick={remove}>Remove it</Button>}
        <span className="min-w-0 flex-1 text-meta text-ink-2">
          {own ? 'You added it in this draft.' : held > 0 ? `It still holds ${plural(held, 'operation')}: move ${held === 1 ? 'it' : 'them'} first, or merge the component.` : 'Its responsibilities and dependencies go with it.'}
        </span>
      </div>
    </section>
  );
}
