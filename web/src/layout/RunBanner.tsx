import { useState } from 'react';
import { api } from '../api/client';
import { nextStep, revising } from '../pipeline/status';
import { stepMeta } from '../pipeline/steps';
import { useRun } from '../run/context';
import { Button, LinkButton, Spinner } from '../ui';
import { failureOf } from './failure';

// The band under the track: which step a running run is on, or the job that makes another revision of its model (with its
// log and a stop button), or why a run stopped without finishing (and its log). Nothing for a run that is done or waiting.

export function RunBanner() {
  const { detail, caseName, run } = useRun();
  if (detail.state === 'running') return <Running />;
  const failure = failureOf(detail);
  if (!failure) return null;
  return (
    <div role="alert" className="flex flex-none items-start justify-between gap-4 border-b border-bad bg-bad-soft px-4 py-2.5 sm:px-7">
      <div className="min-w-0">
        <p className="m-0 font-semibold text-bad">{failure.title}</p>
        <p className="m-0 mt-0.5 break-words font-mono text-meta text-ink">{failure.message}</p>
        <p className="m-0 mt-1 text-ink-2">{failure.hint}</p>
      </div>
      {detail.log && <LinkButton size="sm" variant="quiet" href={api.fileUrl(caseName, run, 'console.log')} target="_blank" rel="noreferrer">Open log</LinkButton>}
    </div>
  );
}

function Running() {
  const { detail, reload } = useRun();
  const [log, setLog] = useState(false);
  const [stopping, setStopping] = useState(false);
  /** What the last stop request said, when it did not stop the job. */
  const [note, setNote] = useState<string | null>(null);
  const key = nextStep(detail);
  const meta = key ? stepMeta(key) : undefined;
  const making = revising(detail) ? detail.model!.revision + 1 : null;
  // A revision starts with step 7 on the comment, which is kept under step 9.
  const now = making !== null && key === '9-review' ? 'changing the model' : meta ? `step ${meta.n} · ${meta.short}` : '';
  const stop = async () => {
    setStopping(true);
    setNote(null);
    try {
      const { stopped } = await api.stopJob();
      if (!stopped) setNote('Nothing was stopped: the job has already ended or is not yours.');
      await reload();
    } catch (cause) {
      setNote(`Could not stop the job: ${cause instanceof Error ? cause.message : String(cause)}`);
    } finally {
      setStopping(false);
    }
  };
  return (
    <div className="flex-none border-b border-line bg-accent-soft px-4 py-2 sm:px-7">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
        <span className="inline-flex items-center gap-2 font-semibold text-accent">
          <Spinner />{making === null ? `Running ${now}` : `Making revision ${making}: ${now}`}
        </span>
        <span className="text-ink-2">
          {meta?.llm || (making !== null && key === '9-review') ? 'Waiting for the LLM; the screen updates when the step is written.' : 'The screen updates when the step is written.'}
          {making !== null && ` Until it is done you see revision ${making - 1}.`}
        </span>
        <span className="ml-auto flex gap-2">
          <Button size="sm" variant="quiet" aria-pressed={log} onClick={() => setLog(!log)}>{log ? 'Hide log' : 'Show log'}</Button>
          {detail.job && <Button size="sm" disabled={stopping} aria-busy={stopping} onClick={stop}>{stopping ? 'Stopping…' : 'Stop'}</Button>}
        </span>
      </div>
      {note && <p role="alert" className="m-0 mt-1.5 text-bad">{note}</p>}
      {log && (
        <pre className="mb-1 mt-2 max-h-52 overflow-auto border border-line bg-sheet p-3 font-mono text-tag text-ink-2">
          {detail.log || 'No log lines yet.'}
        </pre>
      )}
    </div>
  );
}
