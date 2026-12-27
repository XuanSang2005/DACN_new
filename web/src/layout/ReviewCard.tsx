import { useMemo, useState } from 'react';
import { api } from '../api/client';
import type { Finding } from '../api/types';
import { fmtTime } from '../pipeline/format';
import { STOP_LABEL } from '../pipeline/status';
import { stillOpen } from '../records/questions';
import { useRun } from '../run/context';
import { Button, FindingList, INPUT, Sheet } from '../ui';
import { AfterReject } from './AfterReject';
import { ChangeDecision, DecisionHistory, DecisionState } from './Decision';
import { OpenIssues } from './OpenIssues';

// Step 9 (also stage 4.4's human review): accept or reject the revision that is drawn, with what it leaves open in
// words. A rejection says what must change, and leads on to a new run. A decision is added to the run's review log;
// earlier ones stay. Nothing is shown before step 8 has drawn a diagram.

/** `issuesOpen`: the open issues are unfolded until the revision is decided (stage 4.4). */
export function ReviewCard({ issuesOpen = false }: { issuesOpen?: boolean }) {
  const { detail, caseName, run, reload, drafts, setDrafts } = useRun();
  const [findings, setFindings] = useState<Finding[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const names = useMemo(() => new Map((detail.model?.components ?? []).map((c) => [c.id, c.name])), [detail.model]);
  const pkg = detail.package;
  if (!pkg?.rendered) return null;
  const latest = detail.reviews.filter((r) => r.revision === pkg.revision).at(-1);
  const cannotDecide = busy || detail.state === 'running';
  const left = detail.openIssues.length + (detail.model?.openQuestions?.length ?? 0);
  const open = stillOpen(detail.openIssues.length, detail.model?.openQuestions?.length ?? 0);

  const send = async (decision: 'accept' | 'reject') => {
    setBusy(true);
    try {
      const res = await api.review(caseName, run, { revision: pkg.revision, decision, comment: drafts.comment });
      setFindings(res.findings);
      setError(null);
      if (res.ok) setDrafts((d) => ({ ...d, comment: '' }));
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  /** The comment and the two buttons; secondary once a decision exists. */
  const controls = (
    <>
      <input type="text" aria-label="Comment on the review decision" placeholder="Comment (required to reject: what must change)" className={INPUT}
        value={drafts.comment} onChange={(e) => setDrafts((d) => ({ ...d, comment: e.target.value }))} />
      <div className="flex gap-2">
        <Button variant={latest ? 'outline' : 'accent'} className="flex-1" disabled={cannotDecide || latest?.decision === 'accept'} onClick={() => void send('accept')}>
          Accept rev {pkg.revision}
        </Button>
        <Button className="flex-1" disabled={cannotDecide || drafts.comment.trim() === ''} onClick={() => void send('reject')}>Reject rev {pkg.revision}</Button>
      </div>
    </>
  );

  return (
    <Sheet strip={['9 · Review', `rev ${pkg.revision}`]}>
      <div className="grid gap-2.5 px-3.5 pb-3.5 pt-3">
        {latest
          ? <DecisionState state={latest.decision === 'accept' ? 'approved' : 'rejected'} text={`${latest.decision === 'accept' ? 'Accepted' : 'Rejected'} · rev ${pkg.revision}`} at={latest.reviewedAt} comment={latest.comment} />
          : <DecisionState state="waiting" text="Awaiting decision" />}
        <p className="m-0 text-ink-2">
          {open ? <><b className="font-semibold text-wait">{open}</b>{latest ? '.' : `; accepting leaves ${left === 1 ? 'it' : 'them'} open.`}</> : 'Nothing is left open.'}
          {' '}The loop stopped: {STOP_LABEL[pkg.stopped] ?? pkg.stopped}.
        </p>
        {latest?.decision === 'reject' && <AfterReject comment={latest.comment} />}
        {latest ? <ChangeDecision>{controls}</ChangeDecision> : controls}
        {error && <p role="alert" className="m-0 text-bad">{error}</p>}
        {findings.length > 0 && <FindingList findings={findings} />}
        <OpenIssues issues={detail.openIssues} names={names} open={issuesOpen && !latest} />
        {detail.reviews.length > 0 && (
          <DecisionHistory count={detail.reviews.length}>
            {[...detail.reviews].reverse().map((r) => (
              <li key={r.id} className="text-meta">
                <span className="font-mono text-tag text-muted">{r.id} · rev {r.revision} · {fmtTime(r.reviewedAt) ?? r.reviewedAt}</span>
                <span className="block">{r.decision}{r.comment ? `: ${r.comment}` : ''}</span>
              </li>
            ))}
          </DecisionHistory>
        )}
      </div>
    </Sheet>
  );
}
