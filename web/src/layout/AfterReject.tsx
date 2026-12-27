import { useState } from 'react';
import { useRun } from '../run/context';
import { startAgain } from '../run/start-again';
import { Button, Spinner } from '../ui';

/** The way on after a rejection: a new run that opens with this run's answers filled in, to be changed. */
export function AfterReject({ comment }: { comment: string | null }) {
  const { detail, caseName } = useRun();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const run = await startAgain(caseName, detail, comment ?? '');
      window.location.hash = `/${encodeURIComponent(caseName)}/${encodeURIComponent(run)}`;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStarting(false);
    }
  };
  return (
    <div className="grid justify-items-start gap-2 border-t border-line-2 pt-2">
      <p className="m-0 text-ink-2">
        Another model needs other answers. A new run opens with this run’s filled in, for you to change or add to.
      </p>
      <Button variant="accent" disabled={starting || detail.job !== null} onClick={() => void start()}>
        {starting && <Spinner />}Start a new run with these answers <span aria-hidden>→</span>
      </Button>
      {error && <p role="alert" className="m-0 text-meta text-bad">{error}</p>}
    </div>
  );
}
