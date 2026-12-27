import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../api/client';
import type { DeploymentStatus, FactReviewBody, PlacementBody } from '../../api/types';
import { useRun } from '../../run/context';
import type { StageData } from '../../run/stage-status';

// Stage 4.8 actions on GET .../deployment, which app/RunScreen.tsx holds (run/stage-status.ts) so the track follows.
// Opening the screen fetches it again (or joins the fetch the track already asked for); each action answers with
// the new status, which replaces the held one. No polling (the facts call is in the request).

/** A file of the diagram as a download link. */
export interface DiagramFile { text: string; href: string; saveAs: string }

export type DeploymentAction = 'compute' | 'placement' | 'fact' | 'decision';

/** A refused or failed action: which one, the server's message, and its HTTP status (409: refused, 502: provider). */
export interface ActionError { action: DeploymentAction; message: string; status: number | null }

export function useDeployment(data: StageData<DeploymentStatus>) {
  const { caseName, run, detail } = useRun();
  const [busy, setBusy] = useState<DeploymentAction | null>(null);
  const [error, setError] = useState<ActionError | null>(null);
  const { status, loadError, set, open } = data;

  useEffect(() => { void open(); }, [open]);

  const act = useCallback(async (action: DeploymentAction, call: () => Promise<DeploymentStatus>): Promise<boolean> => {
    setBusy(action);
    setError(null);
    try {
      set(await call());
      return true;
    } catch (cause) {
      setError({ action, message: cause instanceof Error ? cause.message : String(cause), status: cause instanceof ApiError ? cause.status : null });
      return false;
    } finally {
      setBusy(null);
    }
  }, [set]);

  return {
    status, loadError, busy, error, running: detail.state === 'running',
    compute: () => act('compute', () => api.computeDeployment(caseName, run)),
    place: (body: PlacementBody) => act('placement', () => api.placeDeployment(caseName, run, body)),
    reviewFact: (body: FactReviewBody) => act('fact', () => api.reviewDeploymentFact(caseName, run, body)),
    decide: (decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED', comment: string) => act('decision', () => api.decideDeployment(caseName, run, { decision, comment })),
    svgUrl: (version: string) => api.deploymentSvgUrl(caseName, run, version),
    /** The diagram, its source and its model, each saved under a name that says case and revision. */
    files: (revision: number, version: string): DiagramFile[] => {
      const name = `${caseName}-rev${revision}-deployment`;
      return [
        { text: 'SVG', href: api.deploymentSvgUrl(caseName, run, version), saveAs: `${name}.svg` },
        { text: 'PlantUML', href: api.deploymentPumlUrl(caseName, run), saveAs: `${name}.puml` },
        { text: 'model.json', href: api.deploymentModelUrl(caseName, run, revision), saveAs: `${name}.json` },
      ];
    },
  };
}

export type DeploymentApi = ReturnType<typeof useDeployment>;
