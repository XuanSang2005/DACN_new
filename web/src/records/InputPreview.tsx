import type { SystemInput } from '../api/types';
import { Cells, cx, Sheet, TAG, useMore } from '../ui';
import { HEAD, ROW } from './table';

// Structured Solution Architect requirements as a sheet: who, what is measured, and every requirement with its
// acceptance criteria count. Shown before a run starts (the candidate input) and as step 0 of a run.

const COLS = 'grid-cols-[64px_128px_minmax(0,1fr)_40px]';

interface InputPreviewProps {
  input: SystemInput;
  /** Where this input comes from, shown above the title. */
  origin: string;
}

export function InputPreview({ input, origin }: InputPreviewProps) {
  const rows = [
    ...input.functional_requirements.map((r) => ({ r, kind: 'Functional' })),
    ...input.non_functional_requirements.map((r) => ({ r, kind: 'Non-functional' })),
    ...input.constraints.map((r) => ({ r, kind: 'Constraint' })),
  ];
  const { shown, more } = useMore(rows, 12);
  const criteria = rows.reduce((n, x) => n + x.r.acceptance_criteria.length, 0);
  const metrics = input.design_preferences?.metric_priorities ?? [];
  const kinds = `${input.functional_requirements.length} FR, ${input.non_functional_requirements.length} NFR, ${input.constraints.length} constraint`;

  return (
    <Sheet className="flex min-w-0 flex-col">
      <div className="border-b border-line px-[18px] pb-3 pt-3.5">
        <div className={TAG}>PREVIEW · {origin}</div>
        <h2 className="m-0 mt-0.5 text-head font-semibold tracking-[-0.015em]">{input.title}</h2>
        {input.context && <p className="m-0 mt-1 text-ink-2">{input.context}</p>}
      </div>

      <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(min(240px,100%),1fr))] gap-px border-b border-line bg-line">
        <div className="bg-sheet px-[18px] pb-2.5 pt-2">
          <dt className={TAG}>ACTORS</dt>
          <dd className="m-0 font-medium">{(input.actors ?? []).join(' · ') || '–'}</dd>
        </div>
        <div className="bg-sheet px-[18px] pb-2.5 pt-2">
          <dt className={TAG}>METRIC PRIORITIES</dt>
          <dd className="m-0 font-mono text-meta">{metrics.map((m, i) => `${i + 1} ${m}`).join(' · ') || '–'}</dd>
        </div>
      </dl>

      <div className="overflow-x-auto">
        <div role="table" aria-label="Requirements in the input" className="min-w-[560px]">
          <div role="row" className={cx(HEAD, COLS)}>
            <span role="columnheader">ID</span>
            <span role="columnheader">TYPE</span>
            <span role="columnheader">REQUIREMENT</span>
            <span role="columnheader" className="text-right">AC</span>
          </div>
          {shown.map(({ r, kind }) => (
            <div role="row" key={`${kind}-${r.id}`} className={cx(ROW, COLS)}>
              <span role="cell" className="break-all font-mono text-meta font-semibold">{r.id}</span>
              <span role="cell" className="text-meta text-ink-2">{kind}{r.priority ? ` · ${r.priority}` : ''}</span>
              <span role="cell" className="min-w-0">
                {r.title && <span className="font-semibold">{r.title}</span>}
                <span className="block text-ink-2">{r.text}</span>
              </span>
              <span role="cell" className="text-right font-mono text-meta">{r.acceptance_criteria.length}</span>
            </div>
          ))}
        </div>
      </div>
      {more}

      <Cells className="mt-auto !border-x-0 !border-b-0" items={[
        { label: 'REQUIREMENT', value: `${rows.length} · ${kinds}` },
        { label: 'ACCEPTANCE CRITERION', value: criteria },
        { label: 'ACTOR', value: input.actors?.length ?? 0 },
      ]} />
    </Sheet>
  );
}
