import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { Quota } from '../../api/types';
import { fmtTime, plural } from '../../pipeline/format';
import { cx } from '../../ui';

/** What is left of the runs of a day, in words. */
export const runsLeft = ({ of, limit, left, nextAt }: Quota): string =>
  `${left} of ${plural(limit, 'run')} left today${of === 'server' ? ' on this server' : ''}${nextAt === null ? '' : `; the next one is possible from ${fmtTime(nextAt)}`}`;

/** How many runs the user can still start today, beside the button that starts one; nothing on a server without a limit. Asked again when `after` changes. */
export function RunsLeft({ after }: { after: unknown }) {
  const [quota, setQuota] = useState<Quota | null>(null);
  useEffect(() => {
    let live = true;
    api.quota().then((answer) => live && setQuota(answer.quota)).catch(() => undefined); // a start over the limit says so itself
    return () => {
      live = false;
    };
  }, [after]);
  if (quota === null) return null;
  return (
    <span title="A run counts for 24 hours from its start, up to its deployment diagram. Building it again, or many more model calls on it, counts as another run."
      className={cx('font-mono text-meta', quota.left === 0 ? 'text-wait' : 'text-ink-2')}>{runsLeft(quota)}</span>
  );
}
