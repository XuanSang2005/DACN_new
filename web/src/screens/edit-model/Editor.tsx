import type { ReactNode } from 'react';
import type { EditsResult, ModelRecords } from '../../api/types';
import { Scroll } from '../../layout/Page';
import { Empty } from '../../ui';
import { ComponentList } from './ComponentList';
import { ComponentPanel } from './ComponentPanel';
import { DraftList } from './DraftList';
import { DraftMovedOn } from './DraftMovedOn';
import { NewComponent } from './NewComponent';
import { SaveBar } from './SaveBar';
import { ADD } from './useOpenForm';
import { useModelEditor } from './useModelEditor';
import { useSave } from './useSave';

interface EditorProps {
  head: ReactNode;
  /** The revision that is changed, its components with their operations. */
  base: ModelRecords;
  revision: number;
  /** Operation names by id. */
  operations: ReadonlyMap<string, string>;
  /** `here`: the editor is still on screen. */
  onSaved: (result: EditsResult, here: boolean) => void;
}

/** The components, the chosen one, and what was changed, side by side on a wide window; under them the way to save. */
export function Editor({ head, base, revision, operations, onSaved }: EditorProps) {
  const editor = useModelEditor(base, revision, operations);
  const saving = useSave(editor, (result, here) => {
    editor.forget();
    onSaved(result, here);
  });
  if (editor.movedOn) return <Scroll>{head}<DraftMovedOn editor={editor} /></Scroll>;
  const { current } = editor;
  const adding = editor.open === ADD.component;
  return (
    <>
      {/* Another component starts at its top. */}
      <Scroll fill resetKey={adding ? ADD.component : current?.id ?? ''} className="content-start xl:h-full xl:grid-rows-[auto_minmax(420px,1fr)]">
        {head}
        {/* A change made while the draft is being saved would be in neither. */}
        <div inert={saving.busy} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3.5 md:grid-cols-[232px_minmax(0,1fr)] xl:min-h-0 xl:grid-cols-[292px_minmax(0,1fr)_360px] xl:grid-rows-[minmax(0,1fr)]">
          <ComponentList editor={editor} />
          {adding ? <NewComponent editor={editor} />
            : current ? <ComponentPanel key={current.id} editor={editor} component={current} />
            : <Empty>The draft leaves no component. Add one, or undo a change.</Empty>}
          <DraftList editor={editor} refused={saving.refused} />
        </div>
      </Scroll>
      <SaveBar editor={editor} saving={saving} />
    </>
  );
}
