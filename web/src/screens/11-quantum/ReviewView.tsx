import { useMemo } from 'react';
import type { QuantumStatus, RoundView } from '../../api/types';
import { fmtTime } from '../../pipeline/format';
import type { QuantumSubstepKey } from '../../pipeline/stages';
import { Empty, Sheet } from '../../ui';
import { draftFrom, rationaleAfter } from './review-form';
import { ReviewForm } from './ReviewForm';
import { RoundSection } from './RoundSection';
import type { QuantumActions } from './useQuantum';

interface Props {
  step: QuantumSubstepKey;
  status: QuantumStatus;
  round: RoundView;
  names: Map<string, string>;
  q: QuantumActions;
  onRecorded: () => void;
}

/** A review step of a round (stations 1–5): editable while the current round is open, what was recorded afterwards. */
export function ReviewView({ step, status, round, names, q, onRecorded }: Props) {
  const ranking = status.characteristicRanking ?? [];
  const lastActor = [...status.rounds].reverse().find((r) => r.review)?.review?.review.actor ?? '';
  if (round.review) return <RecordedReview step={step} round={round} ranking={ranking} names={names} />;
  if (round.round !== status.currentRound) return <Empty>Round {round.round} was never recorded.</Empty>;
  if (!status.proposal) return <Empty>{status.reason ?? 'This round has no suggested starting point.'}</Empty>;
  return (
    <ReviewForm key={`${status.revision}-${round.round}`} step={step} revision={status.revision} round={round.round} proposal={status.proposal}
      ranking={ranking} names={names} actor={lastActor} q={q} onRecorded={onRecorded} />
  );
}

interface RecordedProps { step: QuantumSubstepKey; round: RoundView; ranking: QuantumStatus['characteristicRanking']; names: Map<string, string> }

/** A recorded round, read-only: the reviewed state, marked where the reviewer changed the prefill, and the ranking they saw. */
function RecordedReview({ step, round, ranking, names }: RecordedProps) {
  const recorded = round.review!;
  const draft = useMemo(() => ({ ...draftFrom(recorded.state, false, recorded.review.actor), rationale: recorded.review.rationale }), [recorded]);
  const changed = useMemo(() => ({
    edges: new Set(Object.keys(recorded.review.modes ?? {})),
    labels: new Set((recorded.review.labels ?? []).map((l) => l.characteristicId)),
  }), [recorded]);
  if (step !== 'review') {
    return (
      <>
        {step === 'ranking' && !recorded.ranking && (
          <p className="m-0 text-meta text-ink-2">This round was recorded before its ranking was kept: this is how the characteristics rank now.</p>
        )}
        <RoundSection step={step} proposal={recorded.state} ranking={recorded.ranking ?? ranking} draft={draft} changed={changed} names={names} readOnly setDraft={() => undefined} />
      </>
    );
  }
  return (
    <Sheet strip={[`Round ${round.round} recorded`, fmtTime(recorded.recordedAt) ?? '']}>
      <p className="m-0 px-3.5 py-2.5 text-meta">
        <b>{recorded.review.actor}</b>: {rationaleAfter(recorded.review.actor, recorded.review.rationale)}
        <span className="block text-ink-2">{changed.edges.size} modes and {changed.labels.size} labels changed from the suggestion.</span>
        {round.feedback && <span className="block text-ink-2">Started from the feedback: {round.feedback}</span>}
      </p>
    </Sheet>
  );
}
