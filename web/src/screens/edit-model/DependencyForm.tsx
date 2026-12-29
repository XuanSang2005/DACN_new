import type { Component, Relationship } from '../../api/types';
import { Button, cx, INPUT } from '../../ui';
import { put } from './draft';
import { addDependency, ownEdit, setDependency, type DependencyForm as Values } from './edits';
import { Choice, ComponentSelect, Field, LabelField, LONGEST, ModeField } from './fields';
import { RecordForm } from './RecordForm';
import { SourcesField } from './SourcesField';
import { ADD, PLACE, useFormValues } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** Everything about one dependency but its two ends: between other components it is another one. Without `record` it adds one, in either direction. */
export function DependencyForm({ editor, component, record }: { editor: ModelEditor; component: Component; record?: Relationship }) {
  const { base, steps, model } = editor;
  const [form, change] = useFormValues<Values>(editor, record?.id ?? ADD.dependency(component.id), record
    ? { from: record.from, to: record.to, capability: record.capability, mode: record.mode ?? 'unknown', sourceRequirementIds: record.sourceRequirementIds, basis: record.basis }
    : { from: component.id, to: '', capability: '', mode: 'unknown', sourceRequirementIds: [], basis: 'inferred' });
  const needs = form.from === component.id;
  /** One dependency per direction: those linked already are changed in their own row. */
  const free = model.components.filter((c) => c.id !== component.id
    && !model.relationships.some((r) => (needs ? r.from === component.id && r.to === c.id : r.to === component.id && r.from === c.id)));
  const said = { ...form, capability: form.capability.trim() };
  const drop = () => {
    const own = ownEdit(steps, record!.id);
    if (own) editor.takeBack(own.n);
    else editor.submit(put(base, steps, { op: 'drop_relationship', relationshipId: record!.id }), PLACE.draft);
  };
  const name = (id: string) => model.components.find((c) => c.id === id)?.name ?? id;
  return (
    <RecordForm label={record ? `Edit the dependency of ${name(record.from)} on ${name(record.to)}` : `Add a dependency of ${component.name}`}
      ready={said.capability !== '' && said.from !== '' && said.to !== ''} onCancel={editor.closeForm}
      onAdd={() => editor.submit(record ? setDependency(base, steps, record.id, said) : addDependency(steps, said))}
      aside={record && <Button size="sm" variant="quiet" onClick={drop}>Drop</Button>}>
      {!record && (
        <div className="grid items-start gap-3 sm:grid-cols-2">
          <Choice label="Direction" value={needs ? 'needs' : 'needed'} options={[{ id: 'needs', text: 'it needs' }, { id: 'needed', text: 'it is needed by' }]}
            onPick={(way) => change(way === 'needs' ? { from: component.id, to: '' } : { from: '', to: component.id })} />
          <ComponentSelect first label="THE OTHER COMPONENT" value={needs ? form.to : form.from} components={free} choose={free.length ? 'Choose a component…' : 'Every other component is linked already'}
            onPick={(id) => change(needs ? { to: id } : { from: id })} />
        </div>
      )}
      <Field label="WHAT FOR">
        <textarea autoFocus={record !== undefined} rows={2} className={cx(INPUT, 'min-h-[60px]')} value={form.capability} maxLength={LONGEST.text}
          placeholder="What the one asks of the other" onChange={(e) => change({ capability: e.target.value })} />
      </Field>
      <SourcesField value={form.sourceRequirementIds} onChange={(sourceRequirementIds) => change({ sourceRequirementIds })} />
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <LabelField value={form.basis} sources={form.sourceRequirementIds} adding={!record || ownEdit(steps, record.id) !== undefined} onPick={(basis) => change({ basis })} />
        <ModeField value={form.mode} onPick={(mode) => change({ mode })} />
      </div>
    </RecordForm>
  );
}
