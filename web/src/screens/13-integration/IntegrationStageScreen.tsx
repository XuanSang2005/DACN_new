import { useMemo } from 'react';
import { Loading, Scroll } from '../../layout/Page';
import { StageNav } from '../../layout/StageNav';
import { StaleNote } from '../../layout/StaleNote';
import type { IntegrationStatus } from '../../api/types';
import { useRun } from '../../run/context';
import type { StageData } from '../../run/stage-status';
import { Button, Empty, PageHead, Spinner } from '../../ui';
import { ComputePanel } from './ComputePanel';
import { ConnectorTable } from './ConnectorTable';
import { DecisionPanel } from './DecisionPanel';
import { IntegrationFindings } from './IntegrationFindings';
import { IntegrationReadiness } from './IntegrationReadiness';
import { ObligationsTable } from './ObligationsTable';
import { QuantaTable } from './QuantaTable';
import { ScenarioChecksTable } from './ScenarioChecksTable';
import { SystemDiagram } from './SystemDiagram';
import { useIntegration } from './useIntegration';

// Stage 4.7: the system-wide integration of the accepted revision. (1) compute it from the confirmed
// 4.5 quanta and the 4.6 decision, (2) read quanta, connectors, obligations and scenario checks, (3) resolve each
// finding or keep it outstanding, (4) approve or reject. Code only on the server (src/pipeline/integration-run.ts).

export function IntegrationStageScreen({ data, onChanged }: { data: StageData<IntegrationStatus>; onChanged: () => void }) {
  const { detail, go } = useRun();
  const integration = useIntegration(data, onChanged);
  const { status } = integration;
  const names = useMemo(() => new Map((detail.model?.components ?? []).map((c) => [c.id, c.name])), [detail.model]);
  const out = status?.output ?? null;

  const head = (
    <PageHead tag={`Stage 4.7 · Integration${status?.revision != null ? ` · rev ${status.revision}` : ''}`} title="Integrate the quanta into one architecture"
      right={<StageNav back={{ label: '4.6 Style', view: 'stage-4.6' }} forward={{ label: '4.8 Deployment', view: 'stage-4.8' }} />}
      lead="Connectors between the confirmed quanta, the obligations they carry and three families of checks (model against quanta, style mismatches, quality scenarios), each finding marked as a risk, a trade-off or a sensitivity point. No LLM: you resolve each finding and decide." />
  );

  if (!detail.model) {
    return <Scroll>{head}<Empty>{detail.state === 'running' ? <><Spinner /> Waiting for the component model…</> : 'Run the pipeline through the component diagram (stage 4.3) first.'}</Empty></Scroll>;
  }
  if (integration.loadError) return <Scroll>{head}<p role="alert" className="m-0 text-bad">Could not load stage 4.7: {integration.loadError}</p></Scroll>;
  if (!status) return <Scroll>{head}<Loading /></Scroll>;

  return (
    <Scroll className="grid-cols-[minmax(0,1fr)]">
      {head}
      <IntegrationReadiness status={status} />
      {status.stale && status.staleFinding && (
        <StaleNote rule={status.staleFinding.ruleId}>{status.staleFinding.message} Resolutions and decisions below were made on the old input.</StaleNote>
      )}
      {!status.accepted ? (
        <Empty>
          <span className="grid justify-items-center gap-2.5">
            <span>Accept revision {status.revision ?? detail.model.revision} in stage 4.4 first; 4.7 works only on an accepted revision.</span>
            <Button variant="accent" onClick={() => go('stage-4.4-decision')}>Go to 4.4 Human review →</Button>
          </span>
        </Empty>
      ) : (
        <div className="grid gap-3.5 xl:grid-cols-[minmax(0,1fr)_400px]">
          <div className="flex min-w-0 flex-col gap-3.5">
            {out ? (
              <>
                <SystemDiagram version={out.computedAt} />
                <QuantaTable quanta={out.quanta} names={names} />
                <ConnectorTable connectors={out.connectors} />
                <ObligationsTable obligations={out.obligations} />
                <ScenarioChecksTable checks={out.scenarioChecks} />
              </>
            ) : (
              <Empty>
                <span className="grid justify-items-center gap-2.5">
                  <span>No integration yet.{status.reason ? ` ${status.reason}` : ' Compute it from the confirmed quanta.'}</span>
                  {status.reason && <Button onClick={() => go('stage-4.5')}>Go to 4.5 Quantum →</Button>}
                </span>
              </Empty>
            )}
          </div>
          <aside className="flex min-w-0 flex-col gap-3.5">
            {/* The decision comes first while there is something to decide, so it is in view on a small window. */}
            {out && !status.stale && <DecisionPanel key={out.inputDigest} status={status} integration={integration} />}
            {(!out || status.stale) && <ComputePanel status={status} integration={integration} />}
            {out && <IntegrationFindings status={status} integration={integration} />}
            {out && !status.stale && <ComputePanel status={status} integration={integration} />}
            {out && status.stale && <DecisionPanel key={out.inputDigest} status={status} integration={integration} />}
          </aside>
        </div>
      )}
    </Scroll>
  );
}
