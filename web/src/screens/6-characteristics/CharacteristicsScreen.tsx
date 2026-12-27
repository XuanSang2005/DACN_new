import type { Characteristic, CharacteristicsOutput } from '../../api/types';
import { Loading } from '../../layout/Page';
import { NotWritten } from '../../layout/NotWritten';
import { StepPage } from '../../layout/StepPage';
import { label, plural } from '../../pipeline/format';
import { HEAD, ROW } from '../../records/table';
import { useComponentsAt, useFile } from '../../run/files';
import { cx, Sheet, useMore } from '../../ui';
import { LoopNotRun, useLoopRevision, type LoopScreenProps } from '../../layout/loop-revision';

const STEP = '6-characteristics';
const COLS = 'grid-cols-[48px_minmax(0,3fr)_132px_minmax(0,7fr)]';

/** Step 6 on one revision: which quality needs really shape component boundaries, and split proposals. */
export function CharacteristicsScreen({ rev: asked }: LoopScreenProps) {
  const { rev, picker } = useLoopRevision(STEP, asked);
  const out = useFile<CharacteristicsOutput>(rev === undefined ? null : `${STEP}/rev-${rev}/output.json`);
  const comps = useComponentsAt(rev ?? 0);
  if (rev === undefined) return <LoopNotRun step={STEP} />;
  if (out === undefined) return <StepPage step={STEP} rev={rev} right={picker} title="Characteristics"><Loading /></StepPage>;
  if (out === null) return <NotWritten step={STEP} rev={rev} right={picker} title="Step 6 did not run on this revision">No output.</NotWritten>;

  const names = new Map((comps ?? []).map((c) => [c.id, c.name]));
  const architectural = out.characteristics.filter((c) => c.architectural).length;
  return (
    <StepPage step={STEP} rev={rev} right={picker} title={`${architectural}/${out.characteristics.length} quality needs affect boundaries`}
      lead={`Not every NFR is an architectural characteristic: only a need that changes boundaries, dependencies or coordination counts. ${plural(out.proposals.length, 'split proposal')}; step 7 decides.`}>
      <Sheet className="min-w-0"><NeedTable needs={out.characteristics} /></Sheet>
      {out.proposals.map((p) => (
        <Sheet key={p.id} strip={[`${p.id} · proposed split from ${names.get(p.componentId) ?? p.componentId}`, 'step 7 decides']}>
          <div className="grid gap-1 px-[18px] py-3">
            <p className="m-0">{p.reason}</p>
            <p className="m-0 text-ink-2">Benefit: {p.benefit}</p>
          </div>
        </Sheet>
      ))}
    </StepPage>
  );
}

/** Quality needs, the ones that shape a boundary first. */
function NeedTable({ needs }: { needs: Characteristic[] }) {
  const sorted = needs.slice().sort((a, b) => Number(b.architectural) - Number(a.architectural));
  const { shown, more } = useMore(sorted, 10);
  return (
    <div>
      <div className="overflow-x-auto">
        <div role="table" aria-label="Quality need" className="min-w-[680px]">
          <div role="row" className={cx(HEAD, COLS)}>
            <span role="columnheader">ID</span>
            <span role="columnheader">NEED · QUALITY</span>
            <span role="columnheader">BOUNDARY</span>
            <span role="columnheader">TARGET · IMPACT</span>
          </div>
          {shown.map((c) => (
            <div role="row" key={c.id} className={cx(ROW, COLS)}>
              <span role="cell" className="font-mono text-tag font-medium">{c.id}</span>
              <span role="cell">
                <span className="font-semibold">{c.name}</span>
                <span className="block font-mono text-tag text-muted">{label(c.quality)}{c.priority ? ` · ${c.priority}` : ''}</span>
              </span>
              <span role="cell" className={cx('font-mono text-tag', c.architectural ? 'font-semibold text-accent' : 'text-muted')}>
                {c.architectural ? '◆ architectural' : 'no change'}
              </span>
              <span role="cell" className="min-w-0">
                {c.goal}
                {c.architectural && <span className="mt-0.5 block text-ink-2">{c.effect}</span>}
              </span>
            </div>
          ))}
        </div>
      </div>
      {more}
    </div>
  );
}
