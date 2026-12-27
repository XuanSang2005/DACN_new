import type { QuantumStatus, RoundView } from '../../api/types';
import type { QuantumSubstepKey } from '../../pipeline/stages';
import { Button, Empty } from '../../ui';
import { CountPanel } from './CountPanel';
import { NextRound } from './NextRound';
import { PartitionsPanel } from './PartitionsPanel';
import { SearchSummary } from './SearchSummary';
import { selectionDraftKey } from './selection-draft';
import { SelectionEditor } from './SelectionEditor';
import { SelectionStatus } from './SelectionStatus';
import { SurfacesPanel } from './SurfacesPanel';
import { RejectedOptions } from './Acceptability';
import { TopOptions } from './TopOptions';
import type { QuantumActions } from './useQuantum';

interface Props {
  step: QuantumSubstepKey;
  status: QuantumStatus;
  round: RoundView;
  names: Map<string, string>;
  q: QuantumActions;
  onReview: () => void;
  onStyle: () => void;
}

/**
 * A decision step of a round (stations 6–9): the solver's candidates, the quantum count, the user interfaces and
 * stores, then the guarded selection and the next round. Earlier rounds are read-only. The selection editor is
 * mounted on its own step only; its unsaved draft outlives the other steps (selection-draft.ts).
 */
export function CandidatesView({ step, status, round, names, q, onReview, onStyle }: Props) {
  if (!round.review) {
    return (
      <Empty>
        <span className="grid justify-items-center gap-2.5">
          <span>Round {round.round} is not recorded yet; the candidates are computed when its review is recorded.</span>
          <Button variant="accent" onClick={onReview}>Go to the review →</Button>
        </span>
      </Empty>
    );
  }
  const current = round.round === status.currentRound;
  if (step === 'candidates') {
    return (
      <>
        <SearchSummary round={round} />
        <TopOptions round={round} names={names} />
        <RejectedOptions round={round} names={names} />
        <PartitionsPanel round={round} current={current} names={names} q={q} />
      </>
    );
  }
  if (step === 'count') return <CountPanel round={round} current={current} names={names} q={q} />;
  if (step === 'surfaces') return <SurfacesPanel round={round} current={current} names={names} q={q} />;
  const selectable = current && !!round.options?.leader;
  const draftKey = selectionDraftKey(status.revision, round);
  return (
    <div className="grid items-start gap-3.5 lg:grid-cols-[minmax(0,1fr)_420px]">
      <div className="flex min-w-0 flex-col gap-3.5">
        {selectable && (
          <SelectionEditor key={draftKey} draftKey={draftKey} round={round} components={round.review.state.components} names={names}
            actor={round.review.review.actor} q={q} />
        )}
        {!current && <p className="m-0 text-meta text-muted">Round {round.round} is closed: round {status.currentRound} is the current one.</p>}
      </div>
      <aside className="flex min-w-0 flex-col gap-3.5">
        <SelectionStatus status={status} names={names} onStyle={onStyle} />
        {current && <NextRound status={status} q={q} onStarted={onReview} />}
      </aside>
    </div>
  );
}
