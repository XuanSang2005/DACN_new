import { useState } from 'react';
import type { Component } from '../../api/types';
import { andList, plural } from '../../pipeline/format';
import { operationsOf } from './apply';
import { put } from './draft';
import { ComponentSelect, Field, FIELD } from './fields';
import { RecordForm } from './RecordForm';
import { Nothing, OpenButton, RecordRow, Section } from './Section';
import { ADD } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** The business operations the chosen component carries out. Each moves to another component; none is added or lost here, step 2 found them. */
export function Operations({ editor, component }: { editor: ModelEditor; component: Component }) {
  const held = operationsOf(component);
  const add = ADD.operation(component.id);
  const nameOf = (id: string) => editor.operations.get(id) ?? id;
  return (
    <Section title={plural(held.length, 'operation')} add={{ name: add, label: 'Take over an operation' }} editor={editor}>
      <ul className="m-0 list-none p-0">
        {held.map((id) => {
          if (editor.open === id) return <li key={id}><MoveAway editor={editor} component={component} operationId={id} name={nameOf(id)} /></li>;
          const others = holdersOf(editor, id).filter((c) => c.id !== component.id);
          return (
            <RecordRow key={id} mark={editor.marks.has(id) ? 'moved' : undefined}
              meta={others.length > 0 && <span>Also in {andList(others.map((c) => c.name))}.</span>}
              actions={<OpenButton name={id} editor={editor} label={`Move the operation: ${nameOf(id)}`}>Move</OpenButton>}>
              {nameOf(id)}
            </RecordRow>
          );
        })}
      </ul>
      {editor.open === add ? <TakeOver editor={editor} component={component} nameOf={nameOf} />
        : held.length === 0 && <Nothing>None. “+ Add” takes one over from another component.</Nothing>}
    </Section>
  );
}

const holdersOf = (editor: ModelEditor, operationId: string) => editor.model.components.filter((c) => operationsOf(c).includes(operationId));
/** An external system carries out nothing of this system. */
const internal = (editor: ModelEditor) => editor.model.components.filter((c) => c.kind !== 'external_system');

function MoveAway({ editor, component, operationId, name }: { editor: ModelEditor; component: Component; operationId: string; name: string }) {
  const [to, setTo] = useState('');
  const others = holdersOf(editor, operationId).filter((c) => c.id !== component.id);
  return (
    <RecordForm label={`Move the operation: ${name}`} ready={to !== ''} onCancel={editor.closeForm}
      onAdd={() => editor.submit(put(editor.base, editor.steps, { op: 'move_operation', operationId, to }))}>
      <ComponentSelect first label={`MOVE “${name}” TO`} value={to} choose="Choose a component…" components={internal(editor).filter((c) => c.id !== component.id)} onPick={setTo} />
      {others.length > 0 && <p className="m-0 text-meta text-ink-2">{andList(others.map((c) => c.name))} {others.length === 1 ? 'has' : 'have'} it too. Moved, it is in the chosen component only.</p>}
    </RecordForm>
  );
}

/** Takes an operation over from another component, or one that no component has. */
function TakeOver({ editor, component, nameOf }: { editor: ModelEditor; component: Component; nameOf: (id: string) => string }) {
  const [operationId, setOperationId] = useState('');
  const loose = [...editor.operations.keys()].filter((id) => holdersOf(editor, id).length === 0);
  const groups = [
    ...(loose.length ? [{ label: 'In no component', ids: loose }] : []),
    ...editor.model.components.filter((c) => c.id !== component.id).map((c) => ({ label: c.name, ids: operationsOf(c).filter((id) => holdersOf(editor, id)[0] === c && !operationsOf(component).includes(id)) })),
  ].filter((g) => g.ids.length > 0);
  return (
    <RecordForm label={`Take over an operation into ${component.name}`} ready={operationId !== ''} onCancel={editor.closeForm}
      onAdd={() => editor.submit(put(editor.base, editor.steps, { op: 'move_operation', operationId, to: component.id }))}>
      <Field label="TAKE OVER AN OPERATION">
        <select autoFocus className={FIELD} value={operationId} onChange={(e) => setOperationId(e.target.value)}>
          <option value="">{groups.length ? 'Choose an operation…' : 'No other component has one'}</option>
          {groups.map((g) => <optgroup key={g.label} label={g.label}>{g.ids.map((id) => <option key={id} value={id}>{nameOf(id)}</option>)}</optgroup>)}
        </select>
      </Field>
    </RecordForm>
  );
}
