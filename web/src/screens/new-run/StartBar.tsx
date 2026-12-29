import { BottomBar } from '../../layout/Page';
import { Button, cx } from '../../ui';
import { RunsLeft } from './RunsLeft';
import type { Start } from './useStart';

interface StartBarProps {
  run: Start;
  /** Why it cannot start now; null when it can. */
  blocked: string | null;
  /** What failed: the last start, or loading or checking the input. */
  alert: string | null;
  /** The reason is something wrong with the input, not something to wait for. */
  bad: boolean;
  /** Over in a moment, and the check sheet says it: the bar only keeps the button closed. */
  checking: boolean;
}

/** The way on from an input: steps 0-1, with or without the saved replies of the model. */
export function StartBar({ run: { starting, error, fresh, setFresh, start }, blocked, alert, bad, checking }: StartBarProps) {
  return (
    <BottomBar>
      <Button variant="accent" size="lg" disabled={blocked !== null || starting} title={blocked ?? undefined} onClick={start}>
        {starting ? 'Starting…' : 'Run analysis & clarification'} <span aria-hidden>→</span>
      </Button>
      <RunsLeft after={error} />
      {(alert || (blocked && !checking)) && <span role="alert" className={cx('font-semibold', alert || bad ? 'text-bad' : 'text-wait')}>{alert ?? blocked}</span>}
      <label className="flex items-center gap-1.5 text-ink-2">
        <input type="checkbox" checked={fresh} onChange={(e) => setFresh(e.target.checked)} className="accent-accent" />Ask the model again (ignore saved answers)
      </label>
      <span className="font-mono text-meta text-muted">steps 0–1 · {fresh ? 'new model calls' : 'reuses saved model answers for the same input'}, then waits for the Solution Architect</span>
    </BottomBar>
  );
}
