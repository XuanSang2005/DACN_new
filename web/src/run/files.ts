import { useEffect, useState } from 'react';
import type { Component, RestructureOutput } from '../api/types';
import { useRun } from './context';

// Artefacts of the run on screen, loaded through the run's cache (context.tsx).

/** Loads one artefact; `undefined` until there is an answer (a request that fails is sent again), `null` when the step did not write it. */
export function useFile<T>(path: string | null): T | null | undefined {
  const { load } = useRun();
  const [state, setState] = useState<{ path: string | null; value: T | null | undefined }>({ path, value: undefined });
  useEffect(() => {
    let live = true;
    if (path === null) {
      setState({ path, value: null });
      return;
    }
    setState((s) => (s.path === path ? s : { path, value: undefined }));
    void load<T>(path).then((value) => live && setState({ path, value }));
    return () => {
      live = false;
    };
  }, [path, load]);
  return state.path === path ? state.value : undefined;
}

/** Components as they were at a revision: step 3's at revision 0, step 7's output after that. */
export function useComponentsAt(rev: number): Component[] | undefined {
  const step3 = useFile<{ components: Component[] }>(rev === 0 ? '3-components/output.json' : null);
  const step7 = useFile<RestructureOutput>(rev > 0 ? `7-restructure/rev-${rev - 1}/output.json` : null);
  if (rev === 0) return step3 === undefined ? undefined : step3?.components ?? [];
  return step7 === undefined ? undefined : step7?.model.components ?? [];
}
