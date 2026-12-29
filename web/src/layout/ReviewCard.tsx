import { useMemo, useState } from 'react';
import { api, problemOf } from '../api/client';
import type { Finding } from '../api/types';
import { fmtTime } from '../pipeline/format';
import { notCarriedOut, originOf, revisionOf } from '../pipeline/revisions';
import { revising } from '../pipeline/status';
import type { ViewId } from '../pipeline/views';
import { stillOpen } from '../records/questions';
import { useRun } from '../run/context';
import { Button, FindingList, INPUT, Sheet, Spinner } from '../ui';
import { AfterReject } from './AfterReject';
import { ChangeModel } from './ChangeModel';
import { ChangeDecision, DecisionHistory, DecisionState } from './Decision';
import { OpenIssues } from './OpenIssues';
import { useChangeRequest } from './ReviseFromComment';

// Step 9 (also stage 4.4's human review): the drawn revision, with what it leaves open in words, is accepted, or changed into
// another one by hand or from a comment, or rejected with what must change. A decision is added to the run's review log; earlier
// ones stay, and so do the revisions they are about. Nothing is shown before step 8 has drawn a diagram.

interface ReviewCardProps {
  /** The open issues are unfolded until the revision is decided (stage 4.4). */
  issuesOpen?: boolean;
  /** The address of the model editor that leads back here. */
  editor: ViewId;
}

export function ReviewCard({ issuesOpen = false, editor }: ReviewCardProps) {
  const { detail } = useRun();
  const names = useMemo(() => new Map((detail.model?.components ?? []).map((c) => [c.id, c.name])), [detail.model]);
  const pkg = detail.package;
  if (!pkg?.rendered || !detail.model) return null;
  const latest = detail.reviews.filter((r) => r.revision === pkg.revision).at(-1);
  const left = detail.openIssues.length + (detail.model.openQuestions?.length ?? 0);
  const open = stillOpen(detail.openIssues.length, detail.model.openQuestions?.length ?? 0);
  const making = revising(detail);
  const undone = notCarriedOut(revisionOf(detail, pkg.revision));

  return (
    <Sheet strip={['9 · Review', `rev ${pkg.revision}`]}>
      <div className="grid gap-2.5 px-3.5 pb-3.5 pt-3">
        {/* What a rejection said stands below, in the box from which the next revision is made. */}
        {latest ? (
          <DecisionState state={latest.decision === 'accept' ? 'approved' : 'rejected'} text={`${latest.decision === 'accept' ? 'Accepted' : 'Rejected'} · rev ${pkg.revision}`} at={latest.reviewedAt} comment={latest.decision === 'accept' ? latest.comment : null} />
        ) : !making && <DecisionState state="waiting" text="Awaiting decision" />}
        {making && <Making />}
        <p className="m-0 text-ink-2">
          {open ? <><b className="font-semibold text-wait">{open}</b>{latest || making ? '.' : `; accepting leaves ${left === 1 ? 'it' : 'them'} open.`}</> : 'Nothing is left open.'}
          {' '}{originOf(detail)}
        </p>
        {undone.length > 0 && !making && (
          <details className="border-l-2 border-wait pl-2.5">
            <summary className="cursor-pointer font-semibold text-wait">Part of the comment was not carried out</summary>
            <p className="m-0 mt-1 wrap-anywhere">{undone.join(' ')}</p>
          </details>
        )}
        {!making && <Decide key={pkg.revision} decided={latest?.decision ?? null} editor={editor} />}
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

/** While a comment is made into the next revision: nothing to decide. The band under the track says how far it is and stops it. */
function Making() {
  const { detail } = useRun();
  const [text] = useChangeRequest();
  return (
    <div role="status" className="grid gap-1.5 border-l-2 border-accent pl-2.5">
      <span className="inline-flex items-center gap-2 font-semibold text-accent"><Spinner />Making revision {detail.package!.revision + 1} from your comment</span>
      {text && <span className="clamp-2" title={text}>“{text}”</span>}
      <span className="text-ink-2">It takes about 1 to 3 minutes.</span>
    </div>
  );
}

/** What can be done with the revision as it was decided so far: one way on stands out, the rest is quiet or folded. */
function Decide({ decided, editor }: { decided: 'accept' | 'reject' | null; editor: ViewId }) {
  const { detail, caseName, run, reload, drafts, setDrafts } = useRun();
  const revision = detail.package!.revision;
  const [change] = useChangeRequest();
  /** A comment that did not end in a revision is open again, to be changed. */
  const failed = detail.revisionFailed?.revision === revision + 1;
  const [saying, setSaying] = useState(failed);
  const [state, setState] = useState<{ busy: boolean; error: string | null; findings: Finding[] }>({ busy: false, error: null, findings: [] });
  const locked = state.busy || detail.state === 'running';

  const send = async (decision: 'accept' | 'reject', comment = '') => {
    setState({ busy: true, error: null, findings: [] });
    try {
      const res = await api.review(caseName, run, { revision, decision, comment });
      setState({ busy: false, error: null, findings: res.findings });
      if (res.ok && decision === 'accept') setDrafts((d) => ({ ...d, comment: '' }));
    } catch (cause) {
      setState({ busy: false, error: problemOf(cause), findings: [] });
    }
    await reload();
  };
  /** Accepting with a word on why; `needed` when plain accepting has a button of its own. */
  const acceptWith = (name: string, needed: boolean) => (
    <div className="mt-2 grid gap-2">
      <textarea aria-label="Comment on accepting" rows={2} maxLength={4000} className={INPUT} placeholder="Why you accept it" value={drafts.comment} onChange={(e) => setDrafts((d) => ({ ...d, comment: e.target.value }))} />
      <Button disabled={locked || (needed && drafts.comment.trim() === '')} onClick={() => void send('accept', drafts.comment)}>{name}</Button>
    </div>
  );
  const reject = <Button size="sm" variant="quiet" disabled={locked || change.trim() === ''} onClick={() => void send('reject', change)}>Only reject revision {revision}</Button>;

  return (
    <>
      {decided === null && (
        <>
          <Button variant={saying ? 'outline' : 'accent'} disabled={locked} onClick={() => void send('accept', drafts.comment)}>Accept revision {revision}</Button>
          <ChangeModel editor={editor} saying={saying} onSaying={setSaying} other={reject} />
          <details>
            <summary className="cursor-pointer text-meta font-semibold">Accept with a comment</summary>
            {acceptWith(`Accept revision ${revision} with this comment`, true)}
          </details>
        </>
      )}
      {decided === 'accept' && (
        <ChangeDecision label="Change the model or the decision" open={failed}>
          <p className="m-0 text-meta text-ink-2">Another revision needs its own review, and stages 4.5 to 4.8 start again on it. What was decided on revision {revision} stays with it.</p>
          <ChangeModel editor={editor} saying={saying} onSaying={setSaying} other={reject} />
        </ChangeDecision>
      )}
      {decided === 'reject' && (
        <>
          <AfterReject editor={editor} />
          <ChangeDecision>{acceptWith(`Accept revision ${revision}`, false)}</ChangeDecision>
        </>
      )}
      {state.error && <p role="alert" className="m-0 text-bad">{state.error}</p>}
      {state.findings.length > 0 && <FindingList findings={state.findings} />}
    </>
  );
}
