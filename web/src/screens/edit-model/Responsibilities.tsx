import type { Component, Responsibility } from '../../api/types';
import { plural } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { Button, Reqs } from '../../ui';
import { setResponsibility } from './edits';
import { ResponsibilityForm } from './ResponsibilityForm';
import { Nothing, OpenButton, RecordRow, Section } from './Section';
import { ADD } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** What the chosen component has to see to. One that is unknown is confirmed with a press; everything else is in its form. */
export function Responsibilities({ editor, component }: { editor: ModelEditor; component: Component }) {
  const { requirement } = useRun();
  const list = component.responsibilities;
  const add = ADD.responsibility(component.id);
  const confirm = ({ id, text, sourceRequirementIds }: Responsibility) =>
    editor.change(setResponsibility(editor.base, editor.steps, id, { componentId: component.id, text, sourceRequirementIds, basis: 'inferred' }), id);
  return (
    <Section title={plural(list.length, 'responsibility', 'responsibilities')} add={{ name: add, label: 'Add a responsibility' }} editor={editor}>
      <ul className="m-0 list-none p-0">
        {list.map((r) => (editor.open === r.id ? <li key={r.id}><ResponsibilityForm editor={editor} component={component} record={r} /></li> : (
          <RecordRow key={r.id} basis={r.basis} mark={editor.marks.get(r.id)} meta={<Reqs ids={r.sourceRequirementIds} max={5} requirement={requirement} />}
            actions={<>
              {r.basis === 'unknown' && <Button size="sm" variant="quiet" aria-label={`Confirm: ${r.text}`} onClick={() => confirm(r)}>Confirm</Button>}
              <OpenButton name={r.id} editor={editor} label={`Edit: ${r.text}`}>Edit</OpenButton>
            </>}>
            {r.text}
          </RecordRow>
        )))}
      </ul>
      {editor.open === add ? <ResponsibilityForm editor={editor} component={component} />
        : list.length === 0 && <Nothing>None yet. Add one, or move one here from the component that has it.</Nothing>}
    </Section>
  );
}
