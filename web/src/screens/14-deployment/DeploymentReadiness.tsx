import type { DeploymentStatus } from '../../api/types';
import { fmtTime } from '../../pipeline/format';
import { OneLine } from '../../layout/OneLine';
import { Cells } from '../../ui';
import { isStale } from './stale';

/** What stage 4.8 works on: the revision, its Human Review, how far stage 4.7 is, when the model was computed. */
export function DeploymentReadiness({ status }: { status: DeploymentStatus }) {
  const i = status.integration;
  const integration = !i.computed ? 'Not computed' : i.stale ? 'STALE' : i.approved ? (i.provisional ? 'Approved · provisional' : 'Approved')
    : i.decision === 'HUMAN_REJECTED' ? 'Rejected' : 'Computed · not decided';
  const last = status.decisions.at(-1);
  const stale = isStale(status);
  return (
    <Cells items={[
      { label: 'REVISION', value: status.revision === null ? 'no model' : `rev ${status.revision}` },
      { label: '4.4 REVIEW', value: status.accepted ? 'Accepted' : 'Not accepted', tone: status.accepted ? undefined : 'wait' },
      { label: '4.7 INTEGRATION', value: <OneLine text={integration} />, tone: !i.computed || i.stale || i.provisional || !i.approved ? 'wait' : undefined },
      { label: 'COMPUTED', value: <OneLine text={status.computedAt ? `${fmtTime(status.computedAt) ?? status.computedAt}${stale ? ' · STALE' : ''}` : 'not yet'} />, tone: !status.computedAt || stale ? 'wait' : undefined },
      { label: 'FACTS CALL', value: <OneLine text={status.usage ? `${status.usage.usage.totalTokens} tokens · ${(status.usage.latencyMs / 1000).toFixed(1)} s${status.usage.cached ? ' · cached' : ''}` : '–'} />, tone: status.usage ? undefined : 'muted' },
      { label: 'DECISION', value: <OneLine text={last ? `${last.id} ${last.decision === 'HUMAN_APPROVED' ? (last.provisional ? 'approved · provisional' : 'approved') : 'rejected'}${last.current ? '' : ' · not current'}` : 'none'} />, tone: last ? undefined : 'muted' },
    ]} />
  );
}
