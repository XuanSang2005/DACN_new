import { useCallback, useMemo } from 'react';
import { NotWritten } from '../layout/NotWritten';
import { RunBanner } from '../layout/RunBanner';
import { Track } from '../layout/Track';
import { rowOf } from '../pipeline/status';
import { buildTrack } from '../pipeline/track';
import { EDITORS, resolveView } from '../pipeline/views';
import { countRequirements } from '../records/input';
import { useRun } from '../run/context';
import { RunInputScreen } from '../screens/0-input/RunInputScreen';
import { ClarifyScreen } from '../screens/1-clarify/ClarifyScreen';
import { WorkflowsScreen } from '../screens/2-workflows/WorkflowsScreen';
import { ComponentsScreen } from '../screens/3-components/ComponentsScreen';
import { MappingScreen } from '../screens/4-mapping/MappingScreen';
import { InteractionsScreen } from '../screens/5-interactions/InteractionsScreen';
import { CharacteristicsScreen } from '../screens/6-characteristics/CharacteristicsScreen';
import { RestructureScreen } from '../screens/7-restructure/RestructureScreen';
import { ResultScreen } from '../screens/8-9-result/ResultScreen';
import { EditModelScreen } from '../screens/edit-model/EditModelScreen';
import { StageScreen } from '../screens/stage/StageScreen';
import { QuantumStageScreen } from '../screens/11-quantum/QuantumStageScreen';
import { QUANTUM_SUBSTEPS, REFINEMENT_SUBSTEPS } from '../pipeline/stages';
import { useQuantumStatus } from '../run/quantum';
import { useDeploymentStatus, useIntegrationStatus, useStyleStatus } from '../run/stage-status';
import { useFile } from '../run/files';
import { coverageOf } from '../pipeline/coverage';
import type { MappingOutput } from '../api/types';
import { RefinementStageScreen } from '../screens/stage/RefinementStageScreen';
import { StyleStageScreen } from '../screens/12-style/StyleStageScreen';
import { IntegrationStageScreen } from '../screens/13-integration/IntegrationStageScreen';
import { DeploymentStageScreen } from '../screens/14-deployment/DeploymentStageScreen';

// One run on screen: its track, the band that says it is running or why it stopped, and the
// screen the address picks. This file is the list of screens: a view id on the left, the folder
// under screens/ that draws it on the right.

/** Stage addresses drawn by a screen of their own rather than the generic stage page. */
const OWN_SCREENS = new Set(['stage-4.5', 'stage-4.6', 'stage-4.7', 'stage-4.8']);

interface RunScreenProps {
  /** The view the address names, or 'overview'. */
  view: string;
  /** The revision the address names, for steps 5-7. */
  rev: number | undefined;
}

export function RunScreen({ view: asked, rev }: RunScreenProps) {
  const { detail, input, inputRead, go, run } = useRun();
  const view = resolveView(asked, detail);
  const total = input ? countRequirements(input) : null;
  // Stage 4.5 is not in the run detail; the track and the 4.5 and 4.6 screens share one GET .../quantum.
  const quantum = useQuantumStatus();
  // Neither are 4.7 and 4.8: the track and their screens share GET .../integration and .../deployment, fetched again when 4.5 changes
  // (and not before 4.5 has answered, so a page load asks once).
  const integration = useIntegrationStatus(quantum.status, !quantum.settled);
  const deployment = useDeploymentStatus(quantum.status, !quantum.settled);
  const style = useStyleStatus(quantum.status, !quantum.settled);
  // Step 4's coverage, for the line under its station (the summary row counts links only).
  const mapping = useFile<MappingOutput>(detail.run === run && detail.summary?.rows.some((r) => r.step === '4-mapping' && r.ok) ? '4-mapping/output.json' : null);
  const coverage = useMemo(() => (mapping ? coverageOf(mapping.coverage, mapping.mappings) : null), [mapping]);
  const track = useMemo(() => buildTrack(detail, view, total, { quantum: quantum.status, style: style.status, integration: integration.status, deployment: deployment.status, coverage }),
    [detail, view, total, quantum.status, style.status, integration.status, deployment.status, coverage]);
  const { refresh: refreshIntegration } = integration;
  const { refresh: refreshDeployment } = deployment;
  const { refresh: refreshStyle } = style;
  const afterStyle = useCallback(() => { void refreshStyle(); void refreshIntegration(); void refreshDeployment(); }, [refreshStyle, refreshIntegration, refreshDeployment]);
  const afterIntegration = useCallback(() => void refreshDeployment(), [refreshDeployment]);
  const quantumStep = QUANTUM_SUBSTEPS.find((step) => step.view === view)?.key;
  const editor = EDITORS.find((e) => e.view === view);
  return (
    <>
      <Track model={track} onPick={(v) => go(v)} />
      <RunBanner />
      {view === '0-input' && (input || !inputRead ? <RunInputScreen /> : <NoInput read={rowOf(detail, '0-input') !== undefined} />)}
      {view === '1-clarify' && <ClarifyScreen />}
      {view === '2-workflows' && <WorkflowsScreen />}
      {view === '3-components' && <ComponentsScreen />}
      {view === '4-mapping' && <MappingScreen />}
      {view === '5-interactions' && <InteractionsScreen rev={rev} />}
      {view === '6-characteristics' && <CharacteristicsScreen rev={rev} />}
      {view === '7-restructure' && <RestructureScreen rev={rev} />}
      {view === 'result' && <ResultScreen />}
      {editor && <EditModelScreen back={editor.back} />}
      {(view === 'stage-4.5' || quantumStep) && <QuantumStageScreen step={quantumStep} quantum={quantum} />}
      {REFINEMENT_SUBSTEPS.some((step) => step.view === view)
        && <RefinementStageScreen step={REFINEMENT_SUBSTEPS.find((step) => step.view === view)!.key} />}
      {view === 'stage-4.6' && <StyleStageScreen quantum={quantum.status} onChanged={afterStyle} />}
      {view === 'stage-4.7' && <IntegrationStageScreen data={integration} onChanged={afterIntegration} />}
      {view === 'stage-4.8' && <DeploymentStageScreen data={deployment} />}
      {view.startsWith('stage-') && !editor && !OWN_SCREENS.has(view) && !QUANTUM_SUBSTEPS.some((step) => step.view === view) && !REFINEMENT_SUBSTEPS.some((step) => step.view === view)
        && <StageScreen sec={view.slice('stage-'.length)} />}
    </>
  );
}

/** Step 0 of a run that has none of its output: it did not get that far, or the input did not pass (its findings are listed). */
const NoInput = ({ read }: { read: boolean }) => (
  <NotWritten step="0-input" title={read ? 'The input did not pass step 0' : 'Step 0 did not run'}>
    {read ? 'Nothing was handed on to the next step.' : 'The run ended before it read its input.'}
  </NotWritten>
);
