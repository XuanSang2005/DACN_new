import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, problemOf } from '../api/client';
import type { DeploymentStatus, IntegrationStatus, StyleStatus } from '../api/types';
import { useLatest } from '../ui/latest';
import { usePolling } from '../ui/usePolling';
import { useRun } from './context';
import { RETRY } from './quantum';

// GET .../integration (4.7) and GET .../deployment (4.8) for the run on screen. The run detail carries neither,
// but the track draws their stations from them, so app/RunScreen.tsx holds both once (like run/quantum.ts for
// 4.5) and passes them to the 4.7 and 4.8 screens, whose actions replace them with the status they answer with.
// Fetched when the run has a model, and again when its revision, its reviews or `stamp` (the 4.5 status, whose
// selection 4.7 reads) change; not while `waiting` (4.5 is still being fetched), so one page load asks once.
// A screen calls open() when it opens (it joins a fetch already asked for the same inputs), refresh() after a
// change elsewhere. Answers that come back out of order are dropped (ui/latest.ts), and a fetch that failed is sent
// again until it is answered. RunProvider is keyed by the run, so a status never outlives its run.

export interface StageData<T> {
  status: T | null;
  loadError: string | null;
  set: (status: T) => void;
  /** Fetches again, or joins the fetch already running for the same inputs. */
  open: () => Promise<void>;
  /** Fetches again (something it depends on changed). */
  refresh: () => Promise<void>;
}

function useStageStatus<T>(load: (caseName: string, run: string) => Promise<T>, stamp: unknown, waiting: boolean): StageData<T> {
  const { caseName, run, detail } = useRun();
  const latest = useLatest();
  const [state, setState] = useState<{ status: T | null; loadError: string | null }>({ status: null, loadError: null });
  const revision = detail.model?.revision ?? null;
  const reviews = detail.reviews.length;
  const ready = revision !== null && !waiting;
  // A new object whenever an input of the fetch changes: a fetch started for it is fresh.
  const generation = useMemo(() => ({ caseName, run, revision, reviews, stamp, ready }), [caseName, run, revision, reviews, stamp, ready]);
  const current = useRef(generation);
  useLayoutEffect(() => {
    current.current = generation;
  }, [generation]);
  const flight = useRef<{ generation: object; promise: Promise<void> } | null>(null);

  const start = useCallback(() => {
    const apply = latest.begin();
    const promise: Promise<void> = load(caseName, run).then(
      (status) => void apply(() => setState({ status, loadError: null })),
      (cause: unknown) => void apply(() => setState((s) => ({ status: s.status, loadError: problemOf(cause) }))),
    ).finally(() => {
      if (flight.current?.promise === promise) flight.current = null;
    });
    flight.current = { generation: current.current, promise };
    return promise;
  }, [load, caseName, run, latest]);

  const fresh = useCallback(() => (flight.current?.generation === current.current ? flight.current.promise : start()), [start]);

  useEffect(() => {
    if (revision === null) latest.now(() => setState({ status: null, loadError: null }));
    else if (!waiting) void fresh();
  }, [generation, revision, waiting, fresh, latest]);

  usePolling(start, ready && state.loadError !== null, RETRY);

  const set = useCallback((status: T) => {
    flight.current = null;
    latest.now(() => setState({ status, loadError: null }));
  }, [latest]);
  const open = useCallback(() => (ready ? fresh() : Promise.resolve()), [fresh, ready]);
  const refresh = useCallback(() => (ready ? start() : Promise.resolve()), [start, ready]);
  return { status: state.status, loadError: state.loadError, set, open, refresh };
}

export const useIntegrationStatus = (stamp: unknown, waiting: boolean) => useStageStatus<IntegrationStatus>(api.integration, stamp, waiting);
export const useDeploymentStatus = (stamp: unknown, waiting: boolean) => useStageStatus<DeploymentStatus>(api.deployment, stamp, waiting);
/** GET .../style, for the track's 4.6 station only (the 4.6 screen keeps its own, screens/12-style/useStyle.ts). */
export const useStyleStatus = (stamp: unknown, waiting: boolean) => useStageStatus<StyleStatus>(api.style, stamp, waiting);
