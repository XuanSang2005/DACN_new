import { useState } from 'react';
import { Button, Spinner } from '../ui';

// "Compute again" on a stage that already has a result (4.7, 4.8): a secondary button, never the most prominent
// one, and when something a person did rests on the current result it asks first, saying what computing again costs.

interface RecomputeButtonProps {
  /** The first computation: the primary action of the screen. */
  first: string;
  again: string;
  /** A result exists. */
  computed: boolean;
  /** The result no longer matches its input: computing again is the thing to do, so the button stays primary. */
  stale?: boolean;
  /** A decision, a review or an edit was made on the current result. */
  atStake: boolean;
  /** What computing again costs or replaces, shown before it runs. */
  warning: string;
  busy: boolean;
  disabled: boolean;
  onCompute: () => void;
}

export function RecomputeButton({ first, again, computed, stale = false, atStake, warning, busy, disabled, onCompute }: RecomputeButtonProps) {
  const secondary = computed && !stale;
  const [asking, setAsking] = useState(false);
  if (asking) {
    return (
      <span role="group" aria-label="Confirm computing again" className="flex w-full flex-wrap items-center gap-2 border border-wait bg-wait-soft px-2.5 py-1.5 text-meta text-ink">
        <span>{warning}</span>
        <Button size="sm" variant="accent" onClick={() => { setAsking(false); onCompute(); }}>Yes, compute again</Button>
        <Button size="sm" variant="quiet" onClick={() => setAsking(false)}>Cancel</Button>
      </span>
    );
  }
  return (
    <Button variant={secondary ? 'outline' : 'accent'} size={secondary ? 'sm' : 'md'} disabled={busy || disabled}
      onClick={() => (computed && atStake ? setAsking(true) : onCompute())}>
      {busy && <Spinner />}{computed ? again : first}
    </Button>
  );
}
