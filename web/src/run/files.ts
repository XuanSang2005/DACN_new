import { useEffect, useMemo, useState } from 'react';
import type { Component, InteractionsOutput, ModelRecords } from '../api/types';
import { modelPath } from '../pipeline/revisions';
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

/** The output that made a revision: step 3's, which has components only, or one with a whole model. */
interface Made { components?: Component[]; model?: ModelRecords }
const NONE: Component[] = [];
const componentsOf = (made: Made | null) => made?.model?.components ?? made?.components ?? NONE;

function useMade(rev: number | null): Made | null | undefined {
  const { detail } = useRun();
  return useFile<Made>(rev === null ? null : modelPath(detail, rev) ?? '3-components/output.json');
}

/** The components of a revision, with the operations each holds (model.json leaves those out). Undefined while they load; empty for null. */
export function useComponentsAt(rev: number | null): Component[] | undefined {
  const made = useMade(rev);
  return made === undefined ? undefined : componentsOf(made);
}

/** The whole model of a revision, its dependencies as step 5 left them on it: that is where one that step 7 added gets its mode. Undefined while it loads; empty for null. */
export function useModelAt(rev: number | null): ModelRecords | undefined {
  const made = useMade(rev);
  const step5 = useFile<InteractionsOutput>(rev === null ? null : `5-interactions/rev-${rev}/output.json`);
  return useMemo(() => (made === undefined || step5 === undefined ? undefined
    : { components: componentsOf(made), relationships: step5?.relationships ?? made?.model?.relationships ?? [] }), [made, step5]);
}
