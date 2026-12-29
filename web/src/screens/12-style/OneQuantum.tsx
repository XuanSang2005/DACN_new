import { useState } from 'react';
import type { StyleStatus } from '../../api/types';
import { RecomputeButton } from '../../layout/RecomputeButton';
import { andList } from '../../pipeline/format';
import { useRun } from '../../run/context';
import { useSavedDraft } from '../../run/saved-draft';
import { Button, INPUT, TAG } from '../../ui';
import { styleName } from './names';
import { recomputeCost } from './recompute';
import type { useStyle } from './useStyle';

interface Props {
  status: StyleStatus;
  /** What the result was computed from (revision and time): the unsent reason belongs to it. */
  computed: string;
  style: ReturnType<typeof useStyle>;
}

/**
 * With one quantum: why only the styles that run as one unit are considered, and the way to include the distributed ones
 * for a reason, which stays with the result (ADR 0021). Both ways compute the result again, on the same quanta.
 */
export function OneQuantum({ status, computed, style }: Props) {
  const { caseName, run } = useRun();
  const [reason, setReason, forget] = useSavedDraft(`${caseName}/${run}/style-distributed`, computed, () => '');
  const [asking, setAsking] = useState(reason !== '');
  const { profile, outdated } = status;
  const leftOut = status.recommendation?.s1.notConsidered;
  const given = profile?.groups.length === 1 ? status.input?.distributed?.reason : undefined;
  if (!leftOut && given === undefined) return null;

  const cost = recomputeCost(status);
  const error = style.error?.action === 'compute' ? style.error : null;
  const compute = async (distributed?: { reason: string }) => {
    // Quanta grouped by hand are sent again; without them the server takes the 4.5 selection.
    const groups = profile?.groupsFrom === 'given' ? profile.groups : undefined;
    if (await style.compute({ groups, distributed })) forget();
  };
  const again = (label: string, distributed?: { reason: string }) => (
    <RecomputeButton first={label} again={label} computed atStake={cost !== null} warning={cost ?? ''} busy={style.busy === 'compute'}
      disabled={style.running || distributed?.reason === ''} onCompute={() => void compute(distributed)} />
  );

  return (
    <div className="grid gap-2 px-3.5 pb-3 text-meta text-ink-2">
      <p className="m-0 max-w-[92ch]">
        {leftOut
          ? `One quantum is one unit to deploy, so only the styles that run as one unit are considered. Left out: ${andList(leftOut.styles.map(styleName))}.`
          : `The distributed styles are ranked too, although there is one quantum. Reason given: ${given}`}
      </p>
      {/* An outdated result is computed again from the quanta panel, on what 4.5 confirms now. */}
      {outdated === null && (
        !leftOut ? <div className="flex">{again('Leave them out again')}</div>
          : !asking ? <Button size="sm" variant="quiet" className="justify-self-start" onClick={() => setAsking(true)}>Include them…</Button>
          : (
            <div className="grid gap-2">
              <label className="grid gap-0.5"><span className={TAG}>WHY THE DISTRIBUTED STYLES SHOULD BE CONSIDERED</span>
                <textarea rows={2} className={INPUT} placeholder="Reason (required; it stays with the result)" value={reason} maxLength={1000} onChange={(e) => setReason(e.target.value)} />
              </label>
              <div className="flex flex-wrap gap-2">
                {again('Include them', { reason: reason.trim() })}
                <Button size="sm" variant="quiet" onClick={() => { setReason(''); setAsking(false); }}>Cancel</Button>
              </div>
            </div>
          )
      )}
      {error && <p role="alert" className="m-0 text-bad">{error.message}</p>}
    </div>
  );
}
