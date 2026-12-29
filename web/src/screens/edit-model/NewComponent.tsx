import { Sheet } from '../../ui';
import { NameAndPurpose } from './ComponentHead';
import { COLUMN } from './ComponentPanel';
import { addComponent, type ComponentForm } from './edits';
import { Choice } from './fields';
import { RecordForm } from './RecordForm';
import { ADD, PLACE, useFormValues } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

type Kind = 'component' | 'external_system';
const MEANS: Record<Kind, string> = { component: 'a part of the system that is built', external_system: 'a system of somebody else that it exchanges data with' };

/** The form of a component to add, in the place of the chosen one. Added, it is the chosen one: empty, ready to be given its operations and responsibilities. */
export function NewComponent({ editor }: { editor: ModelEditor }) {
  const [form, change] = useFormValues<ComponentForm & { kind: Kind }>(editor, ADD.component, { name: '', purpose: '', kind: 'component' });
  const said = { ...form, name: form.name.trim(), purpose: form.purpose.trim() };
  const add = () => {
    const { edits, id } = addComponent(editor.steps, said);
    editor.submit(edits, PLACE.panel);
    editor.pick(id);
  };
  return (
    <Sheet strip={['New component']} className={COLUMN}>
      <div className="min-h-0 px-[18px] xl:overflow-y-auto [&>form]:my-0 [&>form]:border-t-0">
        <RecordForm label="Add a component" ready={said.name !== '' && said.purpose !== ''} onAdd={add} onCancel={editor.closeForm}>
          <NameAndPurpose form={form} change={change} />
          <Choice label="Kind" value={form.kind} options={[{ id: 'component', text: 'component' }, { id: 'external_system', text: 'external system' }]} hint={MEANS[form.kind]} onPick={(kind) => change({ kind })} />
        </RecordForm>
      </div>
    </Sheet>
  );
}
