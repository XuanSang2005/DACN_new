import { useState, type ReactNode } from 'react';
import { useRun } from '../run/context';
import { startAgain } from '../run/start-again';
import { Button, Spinner } from '../ui';

interface StartAgainProps {
  /** What the button says. */
  children: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  /** Quiet beside a nearer way on (another revision of this run). */
  variant?: 'accent' | 'quiet';
}

/** Starts a new run that opens with this run's answers filled in, and goes to it (run/start-again.ts). */
export function StartAgain({ children, size = 'md', variant = 'accent' }: StartAgainProps) {
  const { detail, caseName } = useRun();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setStarting(true);
    setError(null);
    try {
      const run = await startAgain(caseName, detail);
      window.location.hash = `/${encodeURIComponent(caseName)}/${encodeURIComponent(run)}`;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStarting(false);
    }
  };
  return (
    <>
      <Button variant={variant} size={size} disabled={starting || detail.job !== null} onClick={() => void start()}>
        {starting && <Spinner />}{children} <span aria-hidden>→</span>
      </Button>
      {error && <p role="alert" className="m-0 text-meta text-bad">{error}</p>}
    </>
  );
}
