import { useId, useState, type ReactNode } from 'react';
import { api, ApiError, problemOf } from '../api/client';
import { useRun } from '../run/context';
import { Button, INPUT, Spinner, TAG } from '../ui';

/**
 * What must change in the drawn revision: as the reviewer typed it, else as the last rejection said. It is kept until a revision
 * was made from a comment: one by hand may be what the platform had to leave to the reviewer, and the rest is still to be asked for.
 */
export function useChangeRequest(): [text: string, set: (text: string) => void] {
  const { detail, drafts, setDrafts } = useRun();
  const base = detail.package!.revision;
  const typed = drafts.change;
  const carriedOut = typed !== undefined && (detail.revisions ?? []).some((r) => r.revision > typed.base && r.kind === 'comment');
  const earlier = typed && !carriedOut ? typed.text : '';
  const latest = detail.reviews.filter((r) => r.revision === base).at(-1);
  const rejected = latest?.decision === 'reject' ? latest.comment ?? '' : '';
  return [typed?.base === base ? typed.text : rejected || earlier, (text) => setDrafts((d) => ({ ...d, change: { base, text } }))];
}

/** The reviewer says what must change and the platform makes the next revision from it. `focus`: the user has just opened it. `other`: what else can be done with the text. */
export function ReviseFromComment({ focus = false, other }: { focus?: boolean; other?: ReactNode }) {
  const { detail, caseName, run, reload } = useRun();
  const [text, setText] = useChangeRequest();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useId();
  const base = detail.package!.revision;
  const failed = detail.revisionFailed?.revision === base + 1 ? detail.revisionFailed : null;

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.reviseFromComment(caseName, run, { base, comment: text.trim() });
      await reload();
    } catch (cause) {
      setError(problemOf(cause));
      // The run has gone on, or something else runs: show how it stands.
      if (cause instanceof ApiError && cause.status === 409) await reload();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-2">
      {failed && <p role="alert" className="m-0 border-l-2 border-bad pl-2.5"><b className="font-semibold text-bad">Revision {failed.revision} was not made.</b> {failed.error} The model is as it was. Send the comment again, or change it first.</p>}
      <label htmlFor={field} className={TAG}>WHAT MUST CHANGE</label>
      <textarea id={field} autoFocus={focus} rows={3} maxLength={4000} className={INPUT} value={text} placeholder="Say it as you would to a colleague" onChange={(e) => setText(e.target.value)} />
      <p className="m-0 text-meta text-ink-2">
        {detail.job !== null ? 'Another run is in progress: this can start when it has finished.' : `The platform changes the model as you say: a few LLM calls, about 1 to 3 minutes. Revision ${base} stays as it is.`}
      </p>
      <Button variant="accent" disabled={busy || text.trim() === '' || detail.job !== null} onClick={() => void make()}>{busy && <Spinner />}Make revision {base + 1} from this comment</Button>
      {error && <p role="alert" className="m-0 text-bad">{error}</p>}
      {other}
    </div>
  );
}
