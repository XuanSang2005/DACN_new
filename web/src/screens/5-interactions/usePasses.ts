import { useEffect, useState } from 'react';
import type { RestructureOutput } from '../../api/types';
import { passesOn, type PassRef } from '../../pipeline/revisions';
import { useRun } from '../../run/context';
import type { Pass } from './outcome';

/** What worked on every revision from 0 to `rev`, in order (pipeline/revisions.ts `passesOn`); undefined while the outputs load. */
export function usePasses(rev: number | undefined): Pass[] | undefined {
  const { detail, load } = useRun();
  const [state, setState] = useState<{ wanted: string; passes: Pass[] } | null>(null);
  // The run detail is a new object on every poll; as text, the list is the same until there is another output. A new row comes with a new `load`.
  const wanted = JSON.stringify(rev === undefined ? [] : passesOn(detail, rev));
  useEffect(() => {
    let live = true;
    const read = async (ref: PassRef | null): Promise<Pass> => {
      const output = ref && (await load<RestructureOutput>(ref.path).catch(() => null));
      return ref && output ? { name: ref.name, output } : null;
    };
    void Promise.all((JSON.parse(wanted) as (PassRef | null)[]).map(read)).then((passes) => live && setState({ wanted, passes }));
    return () => {
      live = false;
    };
  }, [wanted, load]);
  return rev !== undefined && state?.wanted === wanted ? state.passes : undefined;
}
