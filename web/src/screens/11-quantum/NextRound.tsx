import type { QuantumStatus } from '../../api/types';
import { Button, cx, INPUT, Sheet } from '../../ui';
import { useRun } from '../../run/context';
import { ActionNote } from './ActionNote';
import { useFeedbackDraft } from './review-drafts';
import type { QuantumActions } from './useQuantum';

const MAX_FEEDBACK = 1500;

/** Feedback on the current round opens the next one, prefilled with this round's decisions (at most maxRounds). */
export function NextRound({ status, q, onStarted }: { status: QuantumStatus; q: QuantumActions; onStarted: () => void }) {
  const { caseName, run } = useRun();
  const [feedback, setFeedback, forget] = useFeedbackDraft(`${caseName}/${run}`, `${status.revision}/${status.currentRound}`);
  const next = status.currentRound + 1;
  const full = status.currentRound >= status.maxRounds;
  const start = async () => {
    if (await q.nextRound(feedback.trim())) {
      setFeedback('');
      forget();
      onStarted();
    }
  };
  return (
    <Sheet strip={['Next round', `${status.currentRound} of ${status.maxRounds}`]}>
      <div className="grid gap-2 px-3.5 py-3 text-meta">
        {full ? <p className="m-0 text-muted">Stage 4.5 allows at most {status.maxRounds} rounds; this is the last one.</p> : (
          <>
            <label htmlFor="quantum-feedback" className="text-ink-2">
              What should round {next} change? It starts from this round’s decisions; the selection becomes stale if the problem changes.
            </label>
            <textarea id="quantum-feedback" className={cx(INPUT, 'min-h-[64px]')} value={feedback} maxLength={MAX_FEEDBACK}
              onChange={(e) => setFeedback(e.target.value)} placeholder="e.g. REL3 is a queue: make it ASYNC" />
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" disabled={q.locked || !feedback.trim()} onClick={() => void start()}>Start round {next}</Button>
              <span className="text-tag text-muted">{feedback.length} / {MAX_FEEDBACK}</span>
            </div>
          </>
        )}
        <ActionNote q={q} action="next" />
      </div>
    </Sheet>
  );
}
