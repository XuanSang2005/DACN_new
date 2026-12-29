import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api/client';
import { Scroll } from '../../layout/Page';
import { currentRefinementStep, refinementProgress, refinementState } from '../../pipeline/refinement';
import { REFINEMENT_SUBSTEPS, type RefinementSubstepKey } from '../../pipeline/stages';
import { useRun } from '../../run/context';
import { Button, cx, Empty, PageHead, Sheet, Spinner } from '../../ui';
import { Canvas } from '../../records/diagram/Canvas';
import { questionCounts } from '../../records/questions';
import { OpenQuestions } from '../../layout/OpenQuestions';
import { ReviewCard } from '../../layout/ReviewCard';
import { StageNav } from '../../layout/StageNav';
import { SubstepGroup, SubstepTab } from '../../layout/Substeps';
import { LlmReviewPanel } from './LlmReviewPanel';

// Stage 4.4 one step at a time: (1) the advisory LLM review, (2) the Human Review decision.
// The next step's controls appear when the one before has a record; nothing else is on screen.

export function RefinementStageScreen({ step }: { step?: RefinementSubstepKey }) {
  const { detail, caseName, run, go, redirect } = useRun();
  const model = detail.model;
  /** The component picked in the diagram: its questions only. */
  const [focus, setFocus] = useState<string | null>(null);
  const counts = useMemo(() => questionCounts(model?.openQuestions), [model]);
  const names = useMemo(() => new Map((model?.components ?? []).map((c) => [c.id, c.name])), [model]);
  const progress = refinementProgress(detail);
  const current = step ?? currentRefinementStep(progress);
  const index = REFINEMENT_SUBSTEPS.findIndex((item) => item.key === current);
  const meta = REFINEMENT_SUBSTEPS[index]!;
  // The bare stage address opens the step the run is on, then stays there while the user reads it.
  useEffect(() => {
    if (!step && model) redirect(REFINEMENT_SUBSTEPS[index]!.view);
  }, [step, model, index, redirect]);

  if (!model) {
    return <Scroll><Empty>{detail.state === 'running' ? <><Spinner /> Waiting for the component model…</> : 'Run the pipeline through the component diagram (stage 4.3) first.'}</Empty></Scroll>;
  }

  const steps = (
    <nav aria-label="Stage 4.4 steps">
      <SubstepGroup label="Check, then decide" cols="grid-cols-2">
        {REFINEMENT_SUBSTEPS.map((item, i) => {
          const { state, sub } = refinementState(item.key, progress);
          return <SubstepTab key={item.key} mark={`${i + 1} / 2`} name={item.name} sub={sub} state={state}
            current={item.key === current} onOpen={() => go(item.view)} />;
        })}
      </SubstepGroup>
    </nav>
  );

  // The decision step fills the screen: the diagram takes the height the head and the tabs leave, so the whole
  // frame and its zoom control are on screen; the side column scrolls on its own when it is longer.
  const fill = current === 'decision';
  return (
    <Scroll fill={fill} className={cx('grid-cols-[minmax(0,1fr)]', fill && 'lg:h-full lg:grid-rows-[auto_auto_minmax(0,1fr)]')}>
      <PageHead tag={`Stage 4.4 · Refinement · ${index + 1}/2 · rev ${model.revision}`} title={meta.title}
        right={<StageNav back={{ label: '4.3 Diagram', view: 'result' }}
          forward={progress.decision === 'accept' ? { label: '4.5 Quantum', view: 'stage-4.5' } : null} />}
        lead={current === 'llm'
          ? 'The LLM reads the requirements and the model; code checks every answer and sends the problems back for another round. Advisory only.'
          : 'Look at the diagram and at what is still open, then accept the model or change it. Only an accepted revision goes on to stage 4.5 (quantum identification).'} />
      {steps}

      {current === 'llm' && (
        <div className="grid gap-3">
          <LlmReviewPanel />
          <div className="flex flex-wrap items-center gap-2">
            <Button variant={progress.llm ? 'accent' : 'outline'} onClick={() => go('stage-4.4-decision')}>
              {progress.llm ? 'Next: Human review →' : 'Skip to Human review'}
            </Button>
            {!progress.llm && <span className="text-meta text-muted">The LLM review is optional; the decision is always yours.</span>}
          </div>
        </div>
      )}

      {current === 'decision' && (
        <div className="grid gap-4 lg:min-h-0 lg:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex h-[min(640px,68vh)] min-w-0 flex-col lg:h-auto lg:min-h-[360px]">
            {detail.hasSvg
              ? <Canvas src={api.svgUrl(caseName, run, String(model.revision))} components={model.components} relationships={model.relationships} counts={counts} focus={focus} onFocus={setFocus} />
              : <Empty>The current model has no rendered diagram.</Empty>}
          </div>
          {/* The decision comes first, so it is in view on a small window; what it leaves open stands under it. */}
          <aside className="flex min-w-0 flex-col gap-3 lg:min-h-0 lg:overflow-y-auto [&>*]:flex-none">
            <ReviewCard issuesOpen editor="stage-4.4-edit" />
            <Sheet strip={['LLM review', progress.llm ? 'advisory' : 'not run']}>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-meta">
                <span>{progress.llm ? refinementState('llm', progress).sub : 'No LLM review for this revision.'}</span>
                <Button size="sm" variant="quiet" onClick={() => go('stage-4.4-llm')}>{progress.llm ? 'See findings' : 'Run it'}</Button>
              </div>
            </Sheet>
            <OpenQuestions names={names} focus={focus} onFocus={setFocus} className="" />
          </aside>
        </div>
      )}
    </Scroll>
  );
}
