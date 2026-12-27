import type { DeploymentStatus } from '../../api/types';
import { ChangeDecision, DecisionHistory, DecisionState } from '../../layout/Decision';
import { fmtTime } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { useSavedDraft } from '../../run/saved-draft';
import { Button, cx, INPUT, Sheet, Spinner } from '../../ui';
import { isStale } from './stale';
import type { DeploymentApi } from './useDeployment';

/** Approve or reject the current deployment model; approving with open items records it as provisional. Append-only. */
export function DeploymentDecisionPanel({ status, deployment }: { status: DeploymentStatus; deployment: DeploymentApi }) {
  const { caseName, run } = useRun();
  const [comment, setComment, forget] = useSavedDraft(`${caseName}/${run}/deployment-comment`, status.computedAt ?? '', () => '');
  const current = status.decisions.filter((d) => d.current).at(-1);
  const stale = isStale(status);
  const busy = deployment.busy !== null || deployment.running;
  const blocking = status.findings.some((f) => f.severity === 'blocking');
  const warnings = status.findings.filter((f) => f.severity === 'warning').length;
  const error = deployment.error?.action === 'decision' ? deployment.error : null;

  const send = async (decision: 'HUMAN_APPROVED' | 'HUMAN_REJECTED') => {
    if (!(await deployment.decide(decision, comment.trim()))) return;
    setComment('');
    forget();
  };

  const controls = (
    <>
      {stale && <p className="m-0 text-meta text-wait">The model is STALE and cannot be decided; compute it again first.</p>}
      {!stale && warnings > 0 && <p className="m-0 text-meta text-wait">{warnings} warning(s) are open; an approval now is recorded as provisional.</p>}
      <textarea aria-label="Comment on the deployment decision" rows={2} className={INPUT} placeholder="Comment (required to reject: what must change)"
        value={comment} maxLength={4000} onChange={(e) => setComment(e.target.value)} />
      <div className="flex gap-2">
        <Button variant={current ? 'outline' : 'accent'} className="flex-1" onClick={() => void send('HUMAN_APPROVED')}
          disabled={busy || blocking || stale || (current?.decision === 'HUMAN_APPROVED' && !current.provisional)}>
          {deployment.busy === 'decision' ? <Spinner /> : null}Approve
        </Button>
        <Button className="flex-1" disabled={busy || stale || comment.trim() === ''} onClick={() => void send('HUMAN_REJECTED')}>Reject</Button>
      </div>
    </>
  );

  return (
    <Sheet strip={['Decision', status.decisions.length ? `${status.decisions.length} recorded` : 'none yet']}>
      <div className="grid gap-2.5 px-3.5 py-3">
        {current ? (
          <>
            <DecisionState state={current.decision === 'HUMAN_APPROVED' ? 'approved' : 'rejected'} at={current.decidedAt} comment={current.comment}
              text={current.decision === 'HUMAN_REJECTED' ? 'Rejected' : current.provisional ? 'Approved, provisional' : 'Approved'} />
            <ChangeDecision>{controls}</ChangeDecision>
          </>
        ) : controls}
        {error && <p role="alert" className="m-0 text-meta text-bad">{error.message}</p>}
        {status.decisions.length > 0 && (
          <DecisionHistory count={status.decisions.length}>
            {[...status.decisions].reverse().map((d) => (
              <li key={d.id} className={cx('text-meta', !d.current && 'opacity-60')}>
                <span className="font-mono text-tag text-muted">{d.id} · {fmtTime(d.decidedAt) ?? d.decidedAt} · model {d.modelDigest.slice(0, 8)}{d.current ? '' : ' · not current'}</span>
                <span className={cx('block', d.decision === 'HUMAN_REJECTED' && 'text-bad')}>
                  {d.decision === 'HUMAN_APPROVED' ? (d.provisional ? 'Approved (provisional)' : 'Approved') : 'Rejected'}{d.comment ? `: ${d.comment}` : ''}
                </span>
                {d.outstanding.length > 0 && <span className="block text-ink-2">Open: {d.outstanding.join('; ')}</span>}
              </li>
            ))}
          </DecisionHistory>
        )}
      </div>
    </Sheet>
  );
}
