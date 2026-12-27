import { useEffect, useMemo, useState } from 'react';
import { Loading, Scroll } from '../../layout/Page';
import { StageNav } from '../../layout/StageNav';
import { currentQuantumStep, quantumProgress } from '../../pipeline/quantum';
import { QUANTUM_SUBSTEPS, type QuantumSubstepKey } from '../../pipeline/stages';
import { useRun } from '../../run/context';
import type { QuantumData } from '../../run/quantum';
import { Button, Empty, PageHead, Spinner } from '../../ui';
import { CandidatesView } from './CandidatesView';
import { ReviewView } from './ReviewView';
import { StationStrip } from './StationStrip';
import { StepNav } from './StepNav';
import { useQuantum } from './useQuantum';

// Stage 4.5: quantum identification on the accepted revision (ADR 0006), one screen per step like
// 4.2 and 4.3 (pipeline/stages.ts QUANTUM_SUBSTEPS). Review phase (1–5): the ranked characteristics, modes, ISO
// labels and data rules on DACN's prefill, then the round is recorded with who and why and the solver runs.
// Decision phase (6–9): candidates, quantum count, user interfaces and stores, then the guarded selection or
// feedback that opens the next round. Earlier rounds can be looked at, read-only.

export function QuantumStageScreen({ step, quantum }: { step?: QuantumSubstepKey; quantum: QuantumData }) {
  const { detail, go, redirect } = useRun();
  const q = useQuantum(quantum);
  const { status, loadError } = quantum;
  const progress = quantumProgress(detail, status);
  const current = step ?? currentQuantumStep(progress);
  const meta = QUANTUM_SUBSTEPS.find((item) => item.key === current)!;
  const currentRound = status?.currentRound ?? 1;
  const [viewRound, setViewRound] = useState(currentRound);
  // A new round (or another run) shows the current round again.
  useEffect(() => setViewRound(currentRound), [currentRound]);
  // The bare stage address opens the step the round is on, then stays there while the user reads it.
  useEffect(() => {
    if (!step && progress.loaded) redirect(QUANTUM_SUBSTEPS.find((item) => item.key === current)!.view);
  }, [step, progress.loaded, current, redirect]);
  const names = useMemo(() => new Map([...(status?.proposal?.components ?? []), ...(status?.proposal?.externalSystems ?? []),
    ...(status?.rounds.flatMap((r) => r.review?.state.components ?? []) ?? [])].map((c) => [c.id, c.name])), [status]);

  const head = (
    <PageHead tag={`Stage 4.5 · Quantum${status?.revision != null ? ` · rev ${status.revision}` : ''}${progress.loaded ? ` · round ${viewRound}` : ''}`}
      title={meta.title}
      right={<StageNav back={{ label: '4.4 Review', view: 'stage-4.4-decision' }}
        forward={progress.selection === 'CURRENT' ? { label: '4.6 Style', view: 'stage-4.6' } : null} />}
      lead={meta.lead} />
  );

  if (!detail.model) {
    return <Scroll>{head}<Empty>{detail.state === 'running' ? <><Spinner /> Waiting for the component model…</> : 'Run the pipeline through the component diagram (stage 4.3) first.'}</Empty></Scroll>;
  }
  if (loadError && !status) return <Scroll>{head}<p role="alert" className="m-0 text-bad">Could not load stage 4.5: {loadError}</p></Scroll>;
  if (!status) return <Scroll>{head}<Loading /></Scroll>;
  if (!status.accepted) {
    return (
      <Scroll>{head}
        <Empty>
          <span className="grid justify-items-center gap-2.5">
            <span>{status.reason ?? `Accept revision ${detail.model.revision} in stage 4.4 first.`}</span>
            <Button variant="accent" onClick={() => go('stage-4.4-decision')}>Go to 4.4 Human review →</Button>
          </span>
        </Empty>
      </Scroll>
    );
  }
  const round = status.rounds.find((r) => r.round === viewRound) ?? status.rounds.at(-1);

  return (
    <Scroll className="grid-cols-[minmax(0,1fr)]" resetKey={current}>
      {head}
      <StationStrip detail={detail} status={status} current={current} viewRound={viewRound} onStep={go} onRound={setViewRound} />
      {round?.feedback && current === 'ranking' && <p className="m-0 border-l-2 border-accent pl-2 text-meta text-ink-2">Round {round.round} started from the feedback: {round.feedback}</p>}
      {!round ? <Empty>{status.reason ?? 'No round yet.'}</Empty>
        : meta.phase === 'review'
          ? <ReviewView step={current} status={status} round={round} names={names} q={q} onRecorded={() => go('stage-4.5-candidates')} />
          : <CandidatesView step={current} status={status} round={round} names={names} q={q} onReview={() => go(QUANTUM_SUBSTEPS[0].view)} onStyle={() => go('stage-4.6')} />}
      <StepNav current={current} recorded={!!round?.review} onStep={go} />
    </Scroll>
  );
}
