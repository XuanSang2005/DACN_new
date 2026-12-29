import { useMemo, useState } from 'react';
import type { EditsResult, ModelRecords, WorkflowAnalysis } from '../../api/types';
import { Loading, Scroll } from '../../layout/Page';
import { StageNav } from '../../layout/StageNav';
import { useRun } from '../../run/context';
import { useComponentsAt, useFile } from '../../run/files';
import { Empty, PageHead } from '../../ui';
import { Editor } from './Editor';
import { Saved } from './Saved';

// The model changed by hand: the Solution Architect edits the drawn revision and saves it as the next one, which then waits
// for its own review. All of it goes into a draft first (draft.ts), kept in the browser and shown applied to the model;
// nothing is sent before it is saved, and then the server applies it as a whole or not at all.

/** `back`: the screen it was opened from, the result or stage 4.4. */
export function EditModelScreen({ back }: { back: { label: string; view: string } }) {
  const { detail, go, reload } = useRun();
  const { model } = detail;
  /** A revision that was saved with remarks, until the user goes on to it. */
  const [saved, setSaved] = useState<EditsResult | null>(null);
  // model.json leaves out which operations a component holds; the output that made the revision has them.
  const held = useComponentsAt(model?.revision ?? null);
  const analysis = useFile<WorkflowAnalysis>(model ? '2-workflows/output.json' : null);
  const base = useMemo((): ModelRecords | null => {
    if (!model || !held) return null;
    const operations = new Map(held.map((c) => [c.id, c.operationIds ?? []]));
    return { components: model.components.map((c) => ({ ...c, operationIds: operations.get(c.id) ?? [] })), relationships: model.relationships };
  }, [model, held]);
  const operations = useMemo(() => new Map((analysis?.operations ?? []).map((o) => [o.id, o.name])), [analysis]);

  const revision = model?.revision ?? 0;
  const right = <StageNav back={back} />;
  if (saved) return <Scroll><PageHead tag="Step 9 · Review" title={`Revision ${saved.revision} is saved`} right={right} /><Saved revision={saved.revision!} findings={saved.findings} onGo={() => go(back.view)} /></Scroll>;
  const head = (
    <PageHead tag={`Step 9 · Review · rev ${revision}`} title="Edit the model" right={right}
      lead={`What you change here becomes revision ${revision + 1}, with a review of its own. Revision ${revision} stays as it is.`} />
  );
  if (!model) return <Scroll>{head}<Empty>This run has no model to edit yet.</Empty></Scroll>;
  if (!base || analysis === undefined) return <Scroll>{head}<Loading /></Scroll>;

  const onSaved = (result: EditsResult, here: boolean) => {
    // Whoever has gone on to something else meanwhile stays there.
    if (here && result.findings.length > 0) setSaved(result);
    else if (here) go(back.view);
    void reload();
  };
  // A new revision starts with a new editor.
  return <Editor key={revision} head={head} base={base} revision={revision} operations={operations} onSaved={onSaved} />;
}
