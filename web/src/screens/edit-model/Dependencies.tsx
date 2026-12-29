import type { Component, Relationship } from '../../api/types';
import { plural } from '../../pipeline/format';
import { MODE_TITLE } from '../../records/DependencyTable';
import { useRun } from '../../run/context';
import { Button, Reqs } from '../../ui';
import { DependencyForm } from './DependencyForm';
import { setDependency } from './edits';
import { Nothing, OpenButton, RecordRow, Section } from './Section';
import { ADD } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** What the chosen component needs of others, then what others need of it. */
export function Dependencies({ editor, component }: { editor: ModelEditor; component: Component }) {
  const all = editor.model.relationships;
  const add = ADD.dependency(component.id);
  const [needs, needed] = [all.filter((r) => r.from === component.id), all.filter((r) => r.to === component.id)];
  return (
    <Section title={plural(needs.length + needed.length, 'dependency', 'dependencies')} add={{ name: add, label: 'Add a dependency' }} editor={editor}>
      {editor.open === add && <DependencyForm editor={editor} component={component} />}
      {needs.length > 0 && <Side head="It needs" list={needs} other={(r) => r.to} editor={editor} component={component} />}
      {needed.length > 0 && <Side head="It is needed by" list={needed} other={(r) => r.from} editor={editor} component={component} />}
      {needs.length + needed.length === 0 && editor.open !== add && <Nothing>None: it stands alone.</Nothing>}
    </Section>
  );
}

function Side({ head, list, other, editor, component }: { head: string; list: Relationship[]; other: (r: Relationship) => string; editor: ModelEditor; component: Component }) {
  const { requirement } = useRun();
  const nameOf = (id: string) => editor.model.components.find((c) => c.id === id)?.name ?? id;
  const confirm = ({ id, from, to, capability, mode = 'unknown', sourceRequirementIds }: Relationship) =>
    editor.change(setDependency(editor.base, editor.steps, id, { from, to, capability, mode, sourceRequirementIds, basis: 'inferred' }), id);
  return (
    <div className="mb-1">
      <h4 className="m-0 pt-1 text-meta font-semibold">{head}</h4>
      <ul className="m-0 list-none p-0">
        {list.map((r) => {
          const name = nameOf(other(r));
          return editor.open === r.id ? <li key={r.id}><DependencyForm editor={editor} component={component} record={r} /></li> : (
            <RecordRow key={r.id} basis={r.basis} mark={editor.marks.get(r.id)}
              meta={<><span className="font-mono text-tag" title={MODE_TITLE[r.mode ?? 'unknown']}>{r.mode && r.mode !== 'unknown' ? r.mode : 'mode unknown'}</span><Reqs ids={r.sourceRequirementIds} max={5} requirement={requirement} /></>}
              actions={<>
                {r.basis === 'unknown' && <Button size="sm" variant="quiet" aria-label={`Confirm the dependency with ${name}`} onClick={() => confirm(r)}>Confirm</Button>}
                <OpenButton name={r.id} editor={editor} label={`Edit the dependency with ${name}`}>Edit</OpenButton>
              </>}>
              <b className="font-semibold">{name}</b>: {r.capability}
            </RecordRow>
          );
        })}
      </ul>
    </div>
  );
}
