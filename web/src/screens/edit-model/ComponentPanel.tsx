import type { Component } from '../../api/types';
import { Sheet } from '../../ui';
import { operationsOf } from './apply';
import { ComponentHead } from './ComponentHead';
import { Dependencies } from './Dependencies';
import { shownId } from './fields';
import { MergeOrRemove } from './MergeOrRemove';
import { Operations } from './Operations';
import { Responsibilities } from './Responsibilities';
import { PLACE } from './useOpenForm';
import type { ModelEditor } from './useModelEditor';

/** A sheet of the editor: as high as the others on a wide window, where each scrolls on its own. */
export const COLUMN = 'flex min-h-0 min-w-0 flex-col';

/** The chosen component with the draft applied, everything in it open to change. */
export function ComponentPanel({ editor, component }: { editor: ModelEditor; component: Component }) {
  const external = component.kind === 'external_system';
  return (
    <Sheet strip={[`${shownId(component.id)} · ${external ? 'External system' : 'Component'}`, editor.marks.get(component.id)]} className={COLUMN}>
      <div tabIndex={-1} data-focus={PLACE.panel} aria-label={component.name} role="group" className="grid min-h-0 content-start gap-4 px-[18px] pb-4 pt-3 outline-none xl:overflow-y-auto">
        <ComponentHead editor={editor} component={component} />
        <Responsibilities editor={editor} component={component} />
        {(!external || operationsOf(component).length > 0) && <Operations editor={editor} component={component} />}
        <Dependencies editor={editor} component={component} />
        <MergeOrRemove editor={editor} component={component} />
      </div>
    </Sheet>
  );
}
