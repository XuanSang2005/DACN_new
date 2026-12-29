import type { Component } from '../../api/types';
import { cx, INPUT } from '../../ui';
import { setComponent, type ComponentForm } from './edits';
import { Field, FIELD, LONGEST } from './fields';
import { RecordForm } from './RecordForm';
import { OpenButton } from './Section';
import { useFormValues } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** The name and the purpose of the chosen component, and why its boundary is where it is. */
export function ComponentHead({ editor, component }: { editor: ModelEditor; component: Component }) {
  if (editor.open === component.id) return <HeadForm editor={editor} component={component} />;
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="m-0 text-lead font-semibold">{component.name}</h2>
        <p className="m-0 mt-1 text-ink-2">{component.purpose}</p>
        {component.boundaryRationale && (
          <details className="mt-1.5">
            <summary className="cursor-pointer text-meta font-semibold">Why its boundary is here</summary>
            <p className="m-0 mt-1 text-ink-2">{component.boundaryRationale}</p>
          </details>
        )}
      </div>
      <OpenButton name={component.id} editor={editor} label={`Edit the name and the purpose of ${component.name}`}>Edit</OpenButton>
    </div>
  );
}

function HeadForm({ editor, component }: { editor: ModelEditor; component: Component }) {
  const [form, change] = useFormValues<ComponentForm>(editor, component.id, { name: component.name, purpose: component.purpose });
  const said = { name: form.name.trim(), purpose: form.purpose.trim() };
  return (
    <RecordForm label={`Edit ${component.name}`} ready={said.name !== '' && said.purpose !== ''} onCancel={editor.closeForm}
      onAdd={() => editor.submit(setComponent(editor.base, editor.steps, component.id, said))}>
      <NameAndPurpose form={form} change={change} />
    </RecordForm>
  );
}

/** The two texts every component has, also a new one. */
export const NameAndPurpose = ({ form, change }: { form: ComponentForm; change: (some: Partial<ComponentForm>) => void }) => (
  <>
    <Field label="NAME">
      <input autoFocus className={FIELD} value={form.name} maxLength={LONGEST.name} onChange={(e) => change({ name: e.target.value })} />
    </Field>
    <Field label="PURPOSE">
      <textarea rows={2} className={cx(INPUT, 'min-h-[60px]')} value={form.purpose} maxLength={LONGEST.text} placeholder="What it is there for, in one sentence" onChange={(e) => change({ purpose: e.target.value })} />
    </Field>
  </>
);
