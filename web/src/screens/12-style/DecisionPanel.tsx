import { useState } from 'react';
import type { DecisionRecord, Style, StyleRecommendation } from '../../api/types';
import { ChangeDecision, DecisionHistory, DecisionState } from '../../layout/Decision';
import { fmtTime } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { useSavedDraft } from '../../run/saved-draft';
import { Button, cx, FindingList, INPUT, Sheet, Spinner, TAG } from '../../ui';
import { decisionOffer } from './lead';
import { DECIDED, styleName } from './names';
import type { useStyle } from './useStyle';

interface Props {
  rec: StyleRecommendation;
  /** What the result was computed from (revision and time): the unsent comment belongs to it. */
  computed: string;
  /** The result no longer rests on the confirmed quanta: it cannot be decided. */
  outdated: boolean;
  decisions: DecisionRecord[];
  style: ReturnType<typeof useStyle>;
}

/** The next step without a style, said where going on without one is the main button. */
const WITHOUT = 'Go on without one: 4.7 then leaves its style checks out, and an approval there is provisional.';

/**
 * The architect's decision: approve one bundle by its system style, go on without a style, or reject with a comment.
 * Going on without one is offered when no bundle wins, and is the main button when there is no bundle or not enough
 * evidence for one (lead.ts). Decisions are append-only.
 */
export function DecisionPanel({ rec, computed, outdated, decisions, style }: Props) {
  const { caseName, run } = useRun();
  const current = decisions.filter((d) => d.current).at(-1);
  const offer = decisionOffer(rec);
  const [l1, setL1] = useState<Style | ''>(current?.l1 ?? offer.picked);
  const [comment, setComment, forget] = useSavedDraft(`${caseName}/${run}/style-comment`, computed, () => '');
  const canApprove = l1 !== '' && !(current?.decision === 'HUMAN_APPROVED' && current.l1 === l1);
  const busy = style.busy === 'decision' || style.running || outdated;
  const error = style.error?.action === 'decision' ? style.error : null;
  const open = l1 ? rec.cards.filter((c) => c.l1 === l1 && c.required && !c.answered).length : 0;

  const send = async (decision: DecisionRecord['decision']) => {
    const ok = await style.decide({ decision, l1: decision === 'HUMAN_APPROVED' ? l1 || null : null, comment });
    if (!ok) return;
    setComment('');
    forget();
  };

  const main = current ? 'outline' : 'accent';
  const sending = (button: typeof offer.main) => style.busy === 'decision' && offer.main === button && <Spinner />;
  const approve = (variant: 'accent' | 'outline') => (
    <Button variant={variant} className="flex-1" disabled={busy || !canApprove} onClick={() => void send('HUMAN_APPROVED')}>
      {sending('approve')}Approve {l1 ? styleName(l1) : 'a style'}
    </Button>
  );
  const goWithout = (variant: 'accent' | 'outline') => current?.decision !== 'HUMAN_NO_STYLE' && (
    <Button variant={variant} className="flex-1" disabled={busy} onClick={() => void send('HUMAN_NO_STYLE')}>{sending('withoutStyle')}Go on without a style</Button>
  );
  const reject = <Button className="flex-1" disabled={busy || comment.trim() === ''} onClick={() => void send('HUMAN_REJECTED')}>Reject</Button>;
  const bundle = (
    <>
      <label className="grid gap-0.5"><span className={TAG}>{offer.main === 'approve' ? '' : 'OR '}APPROVE THE BUNDLE OF</span>
        <select className={cx(INPUT, 'py-1')} value={l1} onChange={(e) => setL1(e.target.value as Style | '')}>
          {offer.picked === '' && <option value="">Pick a style…</option>}
          {rec.bundles.map((b) => <option key={b.id} value={b.l1}>{offer.main === 'approve' && `#${b.rank} `}{styleName(b.l1)}</option>)}
        </select>
      </label>
      {open > 0 && <p className="m-0 text-meta text-wait">{open} required review card(s) of this bundle are still unanswered.</p>}
    </>
  );
  const note = (
    <textarea aria-label="Comment on the style decision" rows={2} className={INPUT} placeholder="Comment (required to reject: what must change)"
      value={comment} onChange={(e) => setComment(e.target.value)} />
  );
  const controls = offer.main === 'approve' ? (
    <>
      {bundle}{note}
      <div className="flex gap-2">{approve(main)}{reject}</div>
      {offer.withoutStyle && goWithout('outline')}
    </>
  ) : (
    <>
      <p className="m-0 text-meta text-ink-2">
        {offer.approve ? `The evidence is too thin to recommend a style. ${WITHOUT} If you know which style fits, approve it below and say why.`
          : `No style could be recommended, so there is none to approve. ${WITHOUT} Or reject, and change the quanta in 4.5.`}
      </p>
      {note}
      <div className="flex gap-2">{goWithout(main)}{reject}</div>
      {offer.approve && <>{bundle}{approve('outline')}</>}
    </>
  );

  return (
    <Sheet strip={['Decision', decisions.length ? `${decisions.length} recorded` : 'none yet']}>
      <div className="grid gap-2.5 px-3.5 py-3">
        {current ? (
          <>
            <DecisionState state={current.decision === 'HUMAN_REJECTED' ? 'rejected' : 'approved'} at={current.decidedAt} comment={current.comment}
              text={current.decision === 'HUMAN_APPROVED' ? `Approved · ${styleName(current.l1)}` : current.decision === 'HUMAN_NO_STYLE' ? 'Going on without a style' : 'Rejected'} />
            <ChangeDecision>{controls}</ChangeDecision>
          </>
        ) : controls}
        {error && <p role="alert" className="m-0 text-meta text-bad">{error.message}</p>}
        {style.decisionFindings.length > 0 && <FindingList findings={style.decisionFindings} />}
        {decisions.length > 0 && (
          <DecisionHistory count={decisions.length}>
            {[...decisions].reverse().map((d) => (
              <li key={d.id} className={cx('text-meta', !d.current && 'opacity-60')}>
                <span className="font-mono text-tag text-muted">{d.id} · {fmtTime(d.decidedAt) ?? d.decidedAt} · <span title={`Recommendation ${d.recommendationHash}`} className="underline decoration-dotted">recommendation</span>{d.current ? '' : ' · on an earlier result'}</span>
                <span className={cx('block', d.decision === 'HUMAN_REJECTED' && 'text-bad')}>
                  {DECIDED[d.decision]}{d.l1 ? ` ${styleName(d.l1)}` : ''}{d.comment ? `: ${d.comment}` : ''}
                </span>
              </li>
            ))}
          </DecisionHistory>
        )}
      </div>
    </Sheet>
  );
}
