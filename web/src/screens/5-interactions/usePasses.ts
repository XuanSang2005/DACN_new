import { useEffect, useState } from 'react';
import type { RestructureOutput } from '../../api/types';
import { revisionsOf } from '../../pipeline/status';
import { useRun } from '../../run/context';

type Passes = (RestructureOutput | null)[];

/** The step 7 output on every revision from 0 to `rev`, null where step 7 did not run; undefined while they load. */
export function usePasses(rev: number | undefined): Passes | undefined {
  const { detail, load } = useRun();
  const [state, setState] = useState<{ rev: number | undefined; passes: Passes } | null>(null);
  // Only a pass the summary lists wrote output: the last revision usually has none. A new row comes with a new `load`.
  const ran = revisionsOf(detail, '7-restructure').join(' ');
  useEffect(() => {
    if (rev === undefined) return;
    let live = true;
    const read = (n: number) => (ran.split(' ').includes(String(n)) ? load<RestructureOutput>(`7-restructure/rev-${n}/output.json`).catch(() => null) : null);
    void Promise.all(Array.from({ length: rev + 1 }, (_, n) => read(n))).then((passes) => live && setState({ rev, passes }));
    return () => {
      live = false;
    };
  }, [rev, ran, load]);
  return state?.rev === rev ? state?.passes : undefined;
}
