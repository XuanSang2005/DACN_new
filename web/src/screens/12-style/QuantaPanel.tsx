import { useState } from 'react';
import type { QuantumStatus, StyleStatus } from '../../api/types';
import { plural } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { Button, Sheet, Spinner } from '../../ui';
import { GroupEditor } from './GroupEditor';
import { splitExternal } from './grouping';
import { styleName } from './names';
import type { useStyle } from './useStyle';

interface Props {
  status: StyleStatus;
  names: Map<string, string>;
  style: ReturnType<typeof useStyle>;
  /** GET .../quantum: stage 4.5's confirmed selection and whether it is still CURRENT. */
  quantum: QuantumStatus | null;
}

/** Where the quanta come from: stage 4.5's confirmed selection or groups by hand, and what was left out. */
export function QuantaPanel({ status, names, style, quantum }: Props) {
  const { detail } = useRun();
  const [editing, setEditing] = useState(false);
  /** A compute that would undo a decision or clear saved answers waits here for a second click. */
  const [pending, setPending] = useState<{ groups?: string[][] } | null>(null);
  const profile = status.profile;
  // The 4.5 selection counts only for the current revision and while it is CURRENT (as the server checks).
  const selection = quantum?.revision === detail.model?.revision ? quantum?.selection ?? null : null;
  const stale = selection !== null && quantum?.recheck?.status === 'STALE';
  const error = style.error?.action === 'compute' ? style.error : null;
  const busy = style.busy === 'compute' || style.running;
  const { own, external } = splitExternal(detail.model?.components ?? []);

  const run = async (groups?: string[][]) => {
    setPending(null);
    if (await style.compute(groups)) setEditing(false);
  };
  const decided = status.decisions.filter((d) => d.current).at(-1);
  const ask = (groups?: string[][]) => (decided || status.answers.length > 0 ? setPending({ groups }) : void run(groups));

  return (
    <Sheet strip={['Quanta', profile ? plural(profile.groups.length, 'quantum', 'quanta') : 'not computed']}>
      {profile && (
        <ol className="m-0 grid list-none gap-1.5 px-3.5 pt-3">
          {profile.groups.map((group, i) => (
            <li key={i} className="grid grid-cols-[34px_minmax(0,1fr)] gap-1.5 text-meta">
              <b className="font-mono">Q{i + 1}</b>
              <span>{group.map((id) => names.get(id) ?? id).join(', ') || <i className="text-muted">empty</i>}</span>
            </li>
          ))}
        </ol>
      )}
      <div className="grid gap-2.5 px-3.5 py-3">
        {profile && profile.notes.length > 0 && (
          <details>
            <summary className="cursor-pointer text-meta font-semibold text-wait">Left out or assumed ({profile.notes.length})</summary>
            <ul className="m-0 mt-1 grid list-disc gap-0.5 pl-4 text-meta text-ink-2">{profile.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
          </details>
        )}
        <p className="m-0 text-meta text-ink-2">
          {!selection ? 'Stage 4.5 has no confirmed quantum selection for this revision; confirm one there, or group the components by hand.'
            : stale ? `The 4.5 selection of round ${selection.round} is stale: a later round changed the problem. Confirm it again in 4.5, or group by hand.`
            : `Stage 4.5 confirmed ${plural(selection.groups.length, 'quantum', 'quanta')} in round ${selection.round}.`}
        </p>
        {error && (
          <div role="alert" className="grid gap-1.5 border-l-2 border-bad pl-2 text-meta text-bad">
            <span>{error.status === 409 ? 'Refused: ' : ''}{error.message}</span>
            {error.status === 409 && !editing && <Button size="sm" variant="outline" onClick={() => setEditing(true)}>Group by hand instead</Button>}
          </div>
        )}
        {pending ? (
          <div className="grid gap-2 border-[1.5px] border-wait bg-wait-soft p-2.5 text-meta">
            <span>
              Computing again replaces this result.
              {decided && (decided.decision === 'HUMAN_APPROVED'
                ? ` The approval of ${styleName(decided.l1)} stops counting if the result changes; 4.7 and 4.8 then have to be computed again.`
                : ' The decision made on it stops counting if the result changes.')}
              {status.answers.length > 0 && ` The ${plural(status.answers.length, 'saved answer')} on the cards will be cleared.`}
            </span>
            <div className="flex gap-2">
              <Button size="sm" variant="accent" disabled={busy} onClick={() => void run(pending.groups)}>Compute anyway</Button>
              <Button size="sm" variant="quiet" onClick={() => setPending(null)}>Keep this result</Button>
            </div>
          </div>
        ) : !editing && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant={profile && status.outdated === null ? 'outline' : 'accent'} disabled={busy} onClick={() => ask()}>
              {busy ? <><Spinner /> Computing…</> : 'Use the 4.5 selection'}
            </Button>
            <Button size="sm" variant="quiet" disabled={busy} onClick={() => setEditing(true)}>Group by hand</Button>
          </div>
        )}
        {profile && !pending && !editing && status.answers.length > 0 && <p className="m-0 text-tag text-muted">Computing again clears the saved answers.</p>}
      </div>
      {editing && (
        <GroupEditor components={own} external={external} initial={profile?.groups ?? selection?.groups ?? null} busy={busy}
          onCompute={(groups) => ask(groups)} onCancel={() => setEditing(false)} />
      )}
    </Sheet>
  );
}
