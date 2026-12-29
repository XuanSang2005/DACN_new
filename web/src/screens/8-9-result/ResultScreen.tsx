import { useMemo, useState } from 'react';
import { api } from '../../api/client';
import type { InteractionsOutput, MappingOutput, RestructureOutput } from '../../api/types';
import { OneLine } from '../../layout/OneLine';
import { Scroll } from '../../layout/Page';
import { coverageHeadline, coverageOf } from '../../pipeline/coverage';
import { fmtMs, fmtNum, plural } from '../../pipeline/format';
import { modelPath, revisionLine } from '../../pipeline/revisions';
import { totals } from '../../pipeline/status';
import { useRun } from '../../run/context';
import { useFile } from '../../run/files';
import { Button, Cells, Empty, PageHead, Spinner } from '../../ui';
import { Canvas } from '../../records/diagram/Canvas';
import { OldDrawing } from './OldDrawing';
import { RecordsDrawer, type RecordTab } from './RecordsDrawer';
import { OpenQuestions } from '../../layout/OpenQuestions';
import { ReviewCard } from '../../layout/ReviewCard';
import { questionCounts } from '../../records/questions';

// Steps 8-9 on one screen: the drawn diagram of the last revision, beside it the review decision
// and the open questions, and under it a drawer with the model's records and its earlier revisions,
// whose drawing can take the place of the current one to look back at.

const TAG = 'Step 8 · Initial component diagram · report 4.3.6';

export function ResultScreen() {
  const { detail, caseName, run, go } = useRun();
  const model = detail.model;
  const [focus, setFocus] = useState<string | null>(null);
  const [tab, setTab] = useState<RecordTab | null>(null);
  /** An earlier revision whose drawing the user looks at. */
  const [picked, setPicked] = useState<number | null>(null);
  const rev = model?.revision ?? 0;
  const older = picked !== null && picked < rev ? picked : null;
  // The mapping of the drawn revision: step 4's at revision 0, after that the one of the output that made it.
  const mapping4 = useFile<MappingOutput>(model && rev === 0 ? '4-mapping/output.json' : null);
  const made = useFile<RestructureOutput>(model ? modelPath(detail, rev) : null);
  const interactions = useFile<InteractionsOutput>(model ? `5-interactions/rev-${rev}/output.json` : null);
  const mapping = rev === 0 ? mapping4 : made === undefined ? undefined : made?.mapping ?? null;

  const counts = useMemo(() => questionCounts(model?.openQuestions), [model]);

  if (!model) {
    const why = detail.state === 'running' ? <><Spinner /> The pipeline has not reached step 8.</> : 'This run has no model yet. Pick a step on the track to see how far it got.';
    return <Scroll><PageHead tag={TAG} title="No diagram yet" /><Empty>{why}</Empty></Scroll>;
  }

  const names = new Map(model.components.map((c) => [c.id, c.name]));
  const svg = api.svgUrl(caseName, run, String(rev));
  const cost = totals(detail);
  const coverage = !mapping ? '…' : coverageHeadline(coverageOf(mapping.coverage, mapping.mappings));

  return (
    // A box of its own around the page and the drawer, so the drawer can be capped against the height they share.
    <div className="flex min-h-0 flex-1 flex-col">
      <Scroll fill className="grid-cols-[minmax(0,1fr)] xl:h-full xl:grid-cols-[minmax(0,1fr)_348px] xl:grid-rows-[minmax(0,1fr)] xl:gap-x-6">
        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <PageHead tag={TAG} title={`${plural(model.components.length, 'component')}, ${plural(model.relationships.length, 'dependency', 'dependencies')}`}
            right={<Exports rev={rev} svg={svg} puml={api.pumlUrl(caseName, run)} model={`/api/cases/${caseName}/runs/${run}/files/model.json`}
              onQuantum={() => go('stage-4.4')} />} />
          {older !== null ? <OldDrawing revision={older} onClose={() => setPicked(null)} />
            : detail.hasSvg ? <Canvas src={svg} components={model.components} relationships={model.relationships} counts={counts} focus={focus} onFocus={setFocus} />
            : <Empty>Step 8 could not draw this model. <Button size="sm" onClick={() => go('edit-model')}>Edit the model</Button></Empty>}
          <Cells cols="grid-cols-2 xl:grid-cols-4" items={[
            { label: 'REVISION', value: <OneLine text={revisionLine(detail)} /> },
            { label: 'COVERAGE', value: <OneLine text={coverage} /> },
            { label: 'COST', value: <OneLine text={`${plural(cost.calls, 'call')} · ${fmtNum(cost.tokens)} tokens${cost.ms > 1000 ? ` · ${fmtMs(cost.ms)}` : ''}`} /> },
            { label: 'NEXT STAGE', tone: 'muted', value: <NextStage onOpen={() => go('stage-4.4')} /> },
          ]} />
        </div>
        <aside aria-label="Review and open questions" className="flex min-h-0 min-w-0 flex-col gap-3.5 lg:grid lg:grid-cols-2 lg:items-start xl:flex xl:overflow-y-auto">
          <ReviewCard editor="edit-model" />
          <OpenQuestions names={names} focus={focus} onFocus={setFocus} />
        </aside>
      </Scroll>
      <RecordsDrawer model={model} mapping={mapping} interactions={interactions} counts={counts}
        tab={tab} onTab={setTab} focus={focus} onFocus={setFocus} shown={older} onShow={setPicked} />
    </div>
  );
}

/** The drawn revision and the files of the result: the revision is a label, the files are links, the next stage is the action. */
const FILE = 'text-ink underline decoration-rule underline-offset-[3px] hover:text-accent hover:decoration-accent';
const Exports = ({ rev, svg, puml, model, onQuantum }: {
  rev: number; svg: string; puml: string; model: string; onQuantum: () => void;
}) => (
  <span className="flex flex-wrap items-center gap-x-3.5 gap-y-2 font-mono text-meta">
    <span className="rounded-[2px] border border-ink bg-sheet px-2 py-0.5 font-semibold text-ink">rev {rev}</span>
    <span className="flex items-center gap-3">
      <a href={svg} target="_blank" rel="noreferrer" className={FILE}>SVG</a>
      <a href={puml} target="_blank" rel="noreferrer" className={FILE}>PlantUML</a>
      <a href={model} target="_blank" rel="noreferrer" className={FILE}>model.json</a>
    </span>
    <button type="button" onClick={onQuantum} className="border border-ink bg-ink px-3 py-1.5 font-semibold text-white hover:bg-ink-2">
      4.4 Review → 4.5 Quantum
    </button>
  </span>
);

/** The stage after the initial component diagram (the track marks what needs you next). */
const NextStage = ({ onOpen }: { onOpen: () => void }) => (
  <button type="button" onClick={onOpen} className="border-0 bg-transparent p-0 font-semibold text-ink-2 underline decoration-dotted underline-offset-2">
    4.4 Refinement & Human Review
  </button>
);
