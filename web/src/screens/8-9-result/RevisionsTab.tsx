import { useMemo, useState } from 'react';
import type { Revision, WorkflowAnalysis } from '../../api/types';
import { fmtTime, plural } from '../../pipeline/format';
import { makerOf, notCarriedOut } from '../../pipeline/revisions';
import { changeInWords, changesModel } from '../../records/change-words';
import { useRun } from '../../run/context';
import { useFile, useModelAt } from '../../run/files';
import { Button, cx, Spinner, TAG, useMore } from '../../ui';

// Every revision of the run's model, the newest first: who made it and why, what it changed in words, and its drawing. Only
// the last one is reviewed; the others are there to look back at.

interface RevisionsTabProps {
  /** The earlier revision whose drawing is on screen; null for the current one. */
  shown: number | null;
  onShow: (revision: number | null) => void;
}

export function RevisionsTab({ shown, onShow }: RevisionsTabProps) {
  const { detail } = useRun();
  const revisions = [...(detail.revisions ?? [])].sort((a, b) => b.revision - a.revision);
  const [picked, setPicked] = useState<number | null>(shown);
  const chosen = revisions.find((r) => r.revision === picked) ?? revisions[0];
  const decisionOn = (rev: number) => detail.reviews.filter((r) => r.revision === rev).at(-1)?.decision;
  return (
    <div className="grid md:grid-cols-[minmax(0,5fr)_minmax(0,8fr)]">
      <ul className="m-0 list-none border-line p-0 md:border-r">
        {revisions.map((r) => {
          const on = r === chosen;
          const decision = decisionOn(r.revision);
          return (
            <li key={r.revision} className="border-b border-line-2">
              <button type="button" aria-current={on} onClick={() => setPicked(r.revision)}
                className={cx('grid w-full grid-cols-[36px_minmax(0,1fr)_auto] items-start gap-2.5 border-0 px-[18px] py-2 text-left', on ? 'bg-accent-soft' : 'bg-sheet hover:bg-wash')}>
                <span className={cx('pt-0.5 font-mono text-meta font-semibold', on && 'text-accent')}>{r.revision}</span>
                <span className="min-w-0">
                  <span className={cx('block truncate', on && 'font-semibold')}>{makerOf(r)}</span>
                  <span className="block truncate text-meta text-ink-2">{r.revision === 0 ? 'components of step 3, dependencies of step 5' : [fmtTime(r.at), r.note].filter(Boolean).join(' · ') || plural(r.changes.filter(changesModel).length, 'change')}</span>
                </span>
                {decision && <span className={cx('pt-0.5 text-meta', decision === 'reject' ? 'text-bad' : 'text-ink-2')}>{decision === 'accept' ? 'accepted' : 'rejected'}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {chosen && <RevisionDetail key={chosen.revision} revision={chosen} current={detail.model!.revision} shown={shown} onShow={onShow} />}
    </div>
  );
}

function RevisionDetail({ revision: r, current, shown, onShow }: RevisionsTabProps & { revision: Revision; current: number }) {
  const lines = useChangeLines(r);
  const { shown: some, more } = useMore(lines ?? [], 8);
  const drawn = shown === r.revision;
  const undone = notCarriedOut(r);
  return (
    <div className="grid content-start gap-2.5 px-[18px] pb-4 pt-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className={TAG}>REVISION {r.revision}{r.revision === current ? ' · CURRENT' : ''}</div>
          <h2 className="m-0 text-lead font-semibold">{makerOf(r)}</h2>
          {r.note && <p className="m-0 mt-1 text-ink-2">{r.note}</p>}
        </div>
        {r.revision !== current && (r.hasDiagram
          ? <Button size="sm" aria-pressed={drawn} onClick={() => onShow(drawn ? null : r.revision)}>{drawn ? 'Back to the current drawing' : 'Show its drawing'}</Button>
          : <span className="flex-none text-meta text-muted">never drawn</span>)}
      </div>
      {r.revision === 0 ? <p className="m-0 text-ink-2">The model the loop of steps 5 to 7 started from.</p>
        : lines === undefined ? <p className="m-0 inline-flex items-center gap-2 text-ink-2"><Spinner />Loading what changed…</p>
        : lines.length === 0 ? <p className="m-0 text-ink-2">No change is recorded for it.</p> : (
          <div>
            <div className={TAG}>{plural(lines.length, 'CHANGE', 'CHANGES')}</div>
            <ol className="m-0 mt-1 grid list-none gap-1.5 p-0">
              {some.map((line, i) => <li key={i} className="grid grid-cols-[22px_minmax(0,1fr)] items-baseline gap-1.5 wrap-anywhere"><span className="font-mono text-tag text-muted">{i + 1}</span>{line}</li>)}
            </ol>
            {more && <div className="mt-2">{more}</div>}
          </div>
        )}
      {undone.length > 0 && (
        <div>
          <div className={TAG}>NOT CARRIED OUT</div>
          {undone.map((reason, i) => <p key={i} className="m-0 mt-1 wrap-anywhere">{reason}</p>)}
        </div>
      )}
    </div>
  );
}

/** What a revision changed, in words; undefined while the models before and after it load. */
function useChangeLines({ revision, changes }: Revision): string[] | undefined {
  const before = useModelAt(revision === 0 ? null : revision - 1);
  const after = useModelAt(revision);
  const analysis = useFile<WorkflowAnalysis>('2-workflows/output.json');
  return useMemo(() => {
    if (!before || !after || analysis === undefined) return undefined;
    const operations = new Map((analysis?.operations ?? []).map((o) => [o.id, o.name]));
    return changes.filter(changesModel).map((c) => changeInWords(c, { before, after, operations }));
  }, [before, after, analysis, changes]);
}
