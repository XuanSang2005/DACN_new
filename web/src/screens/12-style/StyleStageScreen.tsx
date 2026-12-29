import { useMemo } from 'react';
import type { QuantumStatus } from '../../api/types';
import { Loading, Scroll } from '../../layout/Page';
import { StageNav } from '../../layout/StageNav';
import { StaleNote } from '../../layout/StaleNote';
import { useRun } from '../../run/context';
import { Button, Empty, PageHead, Spinner } from '../../ui';
import { DecisionPanel } from './DecisionPanel';
import { OneQuantum } from './OneQuantum';
import { QuantaPanel } from './QuantaPanel';
import { ResultPanel } from './ResultPanel';
import { ReviewCards } from './ReviewCards';
import { StyleFindings } from './StyleFindings';
import { StyleReadiness } from './StyleReadiness';
import { useStyle } from './useStyle';

// Stage 4.6: the style recommendation of the accepted revision. (1) compute it, with the quanta
// stage 4.5 confirmed or grouped by hand, (2) read the result, (3) answer the review cards, (4) decide.
// Code only on the server (src/pipeline/style-run.ts); nothing here calls an LLM.

/** `quantum`: GET .../quantum, held by app/RunScreen.tsx for the track and the 4.5 screen. */
export function StyleStageScreen({ quantum, onChanged }: { quantum: QuantumStatus | null; onChanged?: () => void }) {
  const { detail, go } = useRun();
  const style = useStyle(onChanged);
  const { status } = style;
  const names = useMemo(() => new Map((detail.model?.components ?? []).map((c) => [c.id, c.name])), [detail.model]);
  const rec = status?.recommendation ?? null;
  const groups = status?.profile?.groups ?? [];
  // A new computation starts the review over, so the forms below start again from what the server has.
  const computed = `${status?.revision ?? ''}-${status?.profile?.computedAt ?? ''}`;
  // Answers on the cards can put another style first and so change the verdict, and with it what the panel picks at first.
  const decisionKey = `${computed}-${rec?.state ?? ''}`;
  const outdated = status?.outdated ?? null;

  const head = (
    <PageHead tag={`Stage 4.6 · Style${status?.revision != null ? ` · rev ${status.revision}` : ''}`} title="Recommend an architectural style"
      right={<StageNav back={{ label: '4.5 Quantum', view: 'stage-4.5' }} forward={{ label: '4.7 Integration', view: 'stage-4.7' }} />}
      lead="Computed from the quanta, their characteristics and the style knowledge base; no LLM. The proposal is advisory: you answer the review cards and record the decision." />
  );

  if (!detail.model) {
    return <Scroll>{head}<Empty>{detail.state === 'running' ? <><Spinner /> Waiting for the component model…</> : 'Run the pipeline through the component diagram (stage 4.3) first.'}</Empty></Scroll>;
  }
  if (style.loadError && !status) return <Scroll>{head}<p role="alert" className="m-0 text-bad">Could not load stage 4.6: {style.loadError}</p></Scroll>;
  if (!status) return <Scroll>{head}<Loading /></Scroll>;

  return (
    <Scroll className="grid-cols-[minmax(0,1fr)]">
      {head}
      <StyleReadiness status={status} />
      {status.accepted && outdated && (
        <StaleNote>{outdated} Compute it again with the 4.5 selection; the decisions below were made on the earlier result and do not count for 4.7.</StaleNote>
      )}
      {!status.accepted ? (
        <Empty>
          <span className="grid justify-items-center gap-2.5">
            <span>Accept revision {status.revision ?? detail.model.revision} in stage 4.4 first; 4.6 works only on an accepted revision.</span>
            <Button variant="accent" onClick={() => go('stage-4.4-decision')}>Go to 4.4 Human review →</Button>
          </span>
        </Empty>
      ) : (
        <div className="grid gap-3.5 xl:grid-cols-[minmax(0,1fr)_380px]">
          <div className="flex min-w-0 flex-col gap-3.5">
            {rec ? <ResultPanel rec={rec} findings={status.findings} groups={groups} names={names} range={<OneQuantum key={computed} status={status} computed={computed} style={style} />} />
              : <Empty>No recommendation yet. Pick where the quanta come from and compute it.</Empty>}
            {rec && <ReviewCards key={computed} computed={computed} rec={rec} saved={status.answers} groups={groups} names={names} style={style} />}
          </div>
          <aside className="flex min-w-0 flex-col gap-3.5">
            {/* The decision comes first while there is something to decide, so it is in view on a small window. */}
            {rec && !outdated && <DecisionPanel key={decisionKey} rec={rec} computed={computed} outdated={false} decisions={status.decisions} style={style} />}
            <QuantaPanel status={status} names={names} style={style} quantum={quantum} />
            {rec && outdated && <DecisionPanel key={decisionKey} rec={rec} computed={computed} outdated decisions={status.decisions} style={style} />}
            {rec && <StyleFindings findings={status.findings} />}
          </aside>
        </div>
      )}
    </Scroll>
  );
}
