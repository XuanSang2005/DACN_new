import type { Component, Responsibility } from '../../api/types';
import { Button, cx, INPUT } from '../../ui';
import { put } from './draft';
import { addResponsibility, ownEdit, setResponsibility, type ResponsibilityForm as Values } from './edits';
import { ComponentSelect, Field, LabelField, LONGEST } from './fields';
import { RecordForm } from './RecordForm';
import { SourcesField } from './SourcesField';
import { ADD, PLACE, useFormValues } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** Everything about one responsibility: what it says, what it rests on, and which component has it. Without `record` it adds one to the component. */
export function ResponsibilityForm({ editor, component, record }: { editor: ModelEditor; component: Component; record?: Responsibility }) {
  const { base, steps } = editor;
  const [form, change] = useFormValues<Values>(editor, record?.id ?? ADD.responsibility(component.id), record
    ? { componentId: component.id, text: record.text, sourceRequirementIds: record.sourceRequirementIds, basis: record.basis }
    : { componentId: component.id, text: '', sourceRequirementIds: [], basis: 'inferred' });
  const said = { ...form, text: form.text.trim() };
  const remove = () => {
    const own = ownEdit(steps, record!.id);
    if (own) editor.takeBack(own.n);
    else editor.submit(put(base, steps, { op: 'remove_responsibility', responsibilityId: record!.id }), PLACE.draft);
  };
  return (
    <RecordForm label={record ? `Edit the responsibility: ${record.text}` : `Add a responsibility to ${component.name}`} ready={said.text !== ''} onCancel={editor.closeForm}
      onAdd={() => editor.submit(record ? setResponsibility(base, steps, record.id, said) : addResponsibility(steps, said))}
      aside={record && <Button size="sm" variant="quiet" onClick={remove}>Remove</Button>}>
      <Field label="RESPONSIBILITY">
        <textarea autoFocus rows={2} className={cx(INPUT, 'min-h-[60px]')} value={form.text} maxLength={LONGEST.text}
          placeholder="What the component has to see to, in one sentence" onChange={(e) => change({ text: e.target.value })} />
      </Field>
      <SourcesField value={form.sourceRequirementIds} onChange={(sourceRequirementIds) => change({ sourceRequirementIds })} />
      <div className="grid items-start gap-3 sm:grid-cols-2">
        <LabelField value={form.basis} sources={form.sourceRequirementIds} adding={!record || ownEdit(steps, record.id) !== undefined} onPick={(basis) => change({ basis })} />
        <ComponentSelect label="IN COMPONENT" value={form.componentId} components={editor.model.components} onPick={(componentId) => change({ componentId })} />
      </div>
    </RecordForm>
  );
}
