import { api } from '../../api/client';
import { Loading } from '../../layout/Page';
import { plural } from '../../pipeline/format';
import { Canvas } from '../../records/diagram/Canvas';
import { useRun } from '../../run/context';
import { useModelAt } from '../../run/files';
import { Button } from '../../ui';

/** The open questions are about the current model, so none is marked on an earlier one. */
const NO_QUESTIONS = new Map<string, number>();

/** An earlier revision as it was drawn, in the place of the current drawing: to look at, and its dependencies to read; nothing is decided on it. */
export function OldDrawing({ revision, onClose }: { revision: number; onClose: () => void }) {
  const { detail, caseName, run } = useRun();
  const model = useModelAt(revision);
  const current = detail.model!.revision;
  return (
    <>
      <div role="status" className="flex flex-none flex-wrap items-center justify-between gap-x-4 gap-y-1.5 border border-accent bg-accent-soft px-3.5 py-1.5">
        <span><b className="font-semibold">Revision {revision} as it was drawn</b>{model && `: ${plural(model.components.length, 'component')}, ${plural(model.relationships.length, 'dependency', 'dependencies')}`}. The review is about revision {current}.</span>
        <Button size="sm" onClick={onClose}>Back to revision {current}</Button>
      </div>
      {model ? <Canvas src={api.revisionSvgUrl(caseName, run, revision)} components={model.components} relationships={model.relationships} counts={NO_QUESTIONS} focus={null} onFocus={() => undefined} /> : <Loading />}
    </>
  );
}
