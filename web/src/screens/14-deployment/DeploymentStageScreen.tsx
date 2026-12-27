import { useMemo, useState } from 'react';
import { Loading, Scroll } from '../../layout/Page';
import { StageNav } from '../../layout/StageNav';
import { StaleNote } from '../../layout/StaleNote';
import type { DeploymentStatus } from '../../api/types';
import { useRun } from '../../run/context';
import type { StageData } from '../../run/stage-status';
import { Button, Empty, PageHead, Spinner } from '../../ui';
import { DeploymentComputePanel } from './DeploymentComputePanel';
import { DeploymentDecisionPanel } from './DeploymentDecisionPanel';
import { DeploymentDiagram } from './DeploymentDiagram';
import { DeploymentFindings } from './DeploymentFindings';
import { DeploymentReadiness } from './DeploymentReadiness';
import { FactsTable } from './FactsTable';
import { LaterQuestions } from './LaterQuestions';
import { NodesTable } from './NodesTable';
import { PathsTable } from './PathsTable';
import { drawnAs } from './placement';
import { PlacementEditor } from './PlacementEditor';
import { isStale } from './stale';
import { TraceDrill } from './TraceDrill';
import { useDeployment } from './useDeployment';

// Stage 4.8: the deployment model of the accepted revision (ADR 0007). (1) compute it — one LLM call
// for facts, the rest is code on the server (src/pipeline/deployment-run.ts), (2) review the facts, (3) read the
// diagram and the tables, move artifacts, drill down to the requirements, (4) decide.

export function DeploymentStageScreen({ data }: { data: StageData<DeploymentStatus> }) {
  const { detail, go } = useRun();
  const deployment = useDeployment(data);
  const { status } = deployment;
  const [selected, setSelected] = useState<string | null>(null);
  const model = status?.model ?? null;
  const ids = useMemo(() => new Set([...(model?.nodes ?? []).map((n) => n.id), ...(model?.artifacts ?? []).map((a) => a.id)]), [model]);
  /** Components and data items by id (C1, D1: the two never meet). */
  const names = useMemo(() => new Map([...(status?.components ?? []), ...(status?.stores ?? [])].map((x) => [x.id, x.name])), [status?.components, status?.stores]);
  const focus = selected && ids.has(selected) ? selected : null;

  const head = (
    <PageHead tag={`Stage 4.8 · Deployment${status?.revision != null ? ` · rev ${status.revision}` : ''}`} title="Derive the deployment model"
      right={<StageNav back={{ label: '4.7 Integration', view: 'stage-4.7' }} />}
      lead="One LLM call reads deployment facts from the requirements, each with its source; environment, nodes, placement and paths are derived by code (each component is packaged as an artifact and deployed on a node) and checked against the component model and stage 4.7. You review the facts, edit the placement and decide." />
  );

  if (!detail.model) {
    return <Scroll>{head}<Empty>{detail.state === 'running' ? <><Spinner /> Waiting for the component model…</> : 'Run the pipeline through the component diagram (stage 4.3) first.'}</Empty></Scroll>;
  }
  if (deployment.loadError) return <Scroll>{head}<p role="alert" className="m-0 text-bad">Could not load stage 4.8: {deployment.loadError}</p></Scroll>;
  if (!status) return <Scroll>{head}<Loading /></Scroll>;
  const stale = isStale(status);

  return (
    <Scroll className="grid-cols-[minmax(0,1fr)]">
      {head}
      <DeploymentReadiness status={status} />
      {stale && (
        <StaleNote>
          {status.integration.stale ? 'Stage 4.7 changed after this model was derived from it. Compute 4.7 again, then this stage.' : 'The input changed after this model was computed. Compute it again.'}
          {' '}Reviews, edits and decisions below were made on the earlier result.
          {status.integration.stale && <Button size="sm" className="ml-2.5" onClick={() => go('stage-4.7')}>Go to 4.7 Integration →</Button>}
        </StaleNote>
      )}
      {!status.accepted ? (
        <Empty>
          <span className="grid justify-items-center gap-2.5">
            <span>Accept revision {status.revision ?? detail.model.revision} in stage 4.4 first; 4.8 works only on an accepted revision.</span>
            <Button variant="accent" onClick={() => go('stage-4.4-decision')}>Go to 4.4 Human review →</Button>
          </span>
        </Empty>
      ) : (
        <div className="grid gap-3.5 xl:grid-cols-[minmax(0,1fr)_400px]">
          <div className="flex min-w-0 flex-col gap-3.5">
            {!model ? <Empty>No deployment model yet.{status.integration.computed ? ' Compute it: one LLM call, then code.' : ' Stage 4.7 must be computed first.'}</Empty> : (
              <>
                {status.hasSvg ? <DeploymentDiagram src={deployment.svgUrl(model.digest)} files={deployment.files(status.revision ?? 0, model.digest)} ids={ids} selected={model && focus && drawnAs(model, focus)} onSelect={setSelected} />
                  : <Empty>No diagram: see the findings.</Empty>}
                <NodesTable model={model} names={names} selected={focus} onSelect={setSelected} />
                <PathsTable model={model} facts={status.facts} />
                <FactsTable status={status} deployment={deployment} />
              </>
            )}
          </div>
          <aside className="flex min-w-0 flex-col gap-3.5">
            {/* The decision comes first while there is something to decide, so it is in view on a small window. */}
            {model && !stale ? <DeploymentDecisionPanel key="decision" status={status} deployment={deployment} /> : <DeploymentComputePanel status={status} deployment={deployment} />}
            {model && (
              <>
                {focus ? <TraceDrill status={status} names={names} selected={focus} /> : <Empty>Click a node or an artifact to trace it to components and requirements.</Empty>}
                <PlacementEditor key={model.digest} model={model} edits={status.placements.length} deployment={deployment} />
                <DeploymentFindings findings={[...status.callFindings, ...status.findings]} />
                {stale ? <DeploymentDecisionPanel key="decision" status={status} deployment={deployment} /> : <DeploymentComputePanel status={status} deployment={deployment} />}
                <LaterQuestions questions={status.laterQuestions} />
              </>
            )}
          </aside>
        </div>
      )}
    </Scroll>
  );
}
