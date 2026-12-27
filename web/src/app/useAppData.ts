import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api, problemOf } from '../api/client';
import type { CaseBrief, Job, RunBrief, RunDetail } from '../api/types';
import { useLatest } from '../ui/latest';
import { usePolling } from '../ui/usePolling';
import { answered, CALM, closed, failed, isNotFound, loadFor, openError, runKey, shownError, shownFor, type Keyed, type Source, type Trouble } from './route-data';
import type { Route } from './routes';

// Everything the frame loads from the server for the address on screen: the cases, the runs of
// the chosen case, the chosen run, and whether a job is running. Each is stored with the address
// it was loaded for, and an answer counts only while that address is open (route-data.ts). While the
// user's own job runs, or after a load has failed, all of it is polled; while someone else's job
// runs, only the case list, slowly, to learn when the server is free again.

const OWN_POLL = { everyMs: 2500, maxMs: 30_000 };
const BUSY_POLL = { everyMs: 10_000, maxMs: 60_000 };

export interface AppData {
  /** Null until the first answer from the server. */
  cases: CaseBrief[] | null;
  /** Runs of the case in the address; empty while they load. */
  runs: RunBrief[];
  /** True once the runs of the case in the address have arrived. */
  runsLoaded: boolean;
  /** The run in the address; null while it loads, and on the new-run and history screens. */
  detail: RunDetail | null;
  /** The case or the run in the address does not exist (or is not the user's). */
  missing: 'case' | 'run' | null;
  /** The job the UI server is running, if any. */
  job: Job | null;
  /** A run-case started outside the UI that is still running, as "<case>/<run>". */
  external: string | null;
  /** A job runs on the server; `job` is null when it belongs to another user. */
  serverBusy: boolean;
  /** What could not be loaded for the page in the address and is asked for again, unless the user closed it. */
  error: string | null;
  clearError: () => void;
  /** Reloads the lists (after a case was added). */
  refreshLists: () => Promise<void>;
  /** Reloads the run and the lists (after an answer or a review was sent). */
  reload: () => Promise<void>;
}

const quiet = (p: Promise<void>) => p.catch(() => undefined);

export function useAppData(route: Route): AppData {
  const { caseName, run } = route;
  const [cases, setCases] = useState<CaseBrief[] | null>(null);
  const [server, setServer] = useState<{ job: Job | null; external: string | null; busy: boolean }>({ job: null, external: null, busy: false });
  const [runs, setRuns] = useState<Keyed<RunBrief[]> | null>(null);
  const [detail, setDetail] = useState<Keyed<RunDetail> | null>(null);
  const [trouble, setTrouble] = useState<Trouble>(CALM);
  const casesSeq = useLatest();
  const runsSeq = useLatest();
  const detailSeq = useLatest();
  /** The address on screen now, for the answers that come back after the user has moved on. */
  const open = useRef(route);
  useLayoutEffect(() => {
    open.current = route;
  }, [route]);

  const fail = useCallback((from: Source, cause: unknown) => {
    const page = open.current;
    setTrouble((t) => failed(t, from, page, problemOf(cause)));
  }, []);
  const good = useCallback((from: Source) => setTrouble((t) => answered(t, from)), []);

  const loadCases = useCallback(() => loadFor(api.cases, casesSeq, () => true, {
    value: (c) => {
      setCases(c.cases);
      setServer({ job: c.job, external: c.external, busy: c.busy === true });
      good('cases');
    },
    error: (cause) => fail('cases', cause),
  }), [casesSeq, fail, good]);

  const loadRuns = useCallback(async () => {
    if (!caseName) return;
    await loadFor(() => api.runs(caseName), runsSeq, () => open.current.caseName === caseName, {
      value: ({ runs: list }) => {
        setRuns({ key: caseName, value: list, missing: false });
        good('runs');
      },
      error: (cause) => {
        if (!isNotFound(cause)) return fail('runs', cause);
        setRuns({ key: caseName, value: null, missing: true });
        good('runs');
      },
    });
  }, [caseName, runsSeq, fail, good]);

  const loadDetail = useCallback(async () => {
    const key = runKey(caseName, run);
    if (!caseName || !key) return;
    await loadFor(() => api.run(caseName, run!), detailSeq, () => runKey(open.current.caseName, open.current.run) === key, {
      value: (value) => {
        setDetail({ key, value, missing: false });
        good('detail');
      },
      error: (cause) => {
        if (!isNotFound(cause)) return fail('detail', cause);
        setDetail({ key, value: null, missing: true });
        good('detail');
      },
    });
  }, [caseName, run, detailSeq, fail, good]);

  // The case list (and whether a job runs) again whenever the case changes.
  useEffect(() => {
    void quiet(loadCases());
  }, [loadCases, caseName]);
  useEffect(() => {
    void quiet(loadRuns());
  }, [loadRuns]);
  useEffect(() => {
    void quiet(loadDetail());
  }, [loadDetail]);

  const shownRuns = shownFor(runs, caseName);
  const shownDetail = shownFor(detail, runKey(caseName, run));
  const ownRunning = server.job !== null || shownDetail?.value?.state === 'running';
  const everything = ownRunning || openError(trouble, route) !== null;
  usePolling(async () => {
    await Promise.all([loadDetail(), loadCases(), loadRuns()]);
  }, everything, OWN_POLL);
  usePolling(loadCases, !everything && (server.busy || server.external !== null), BUSY_POLL);

  const refreshLists = useCallback(async () => {
    await Promise.all([quiet(loadCases()), quiet(loadRuns())]);
  }, [loadCases, loadRuns]);

  const reload = useCallback(async () => {
    await quiet(loadDetail());
    await refreshLists();
  }, [loadDetail, refreshLists]);

  return {
    cases,
    runs: shownRuns?.value ?? [],
    runsLoaded: shownRuns !== null && !shownRuns.missing,
    detail: shownDetail?.value ?? null,
    missing: shownRuns?.missing ? 'case' : shownDetail?.missing ? 'run' : null,
    job: server.job,
    external: server.external,
    serverBusy: server.busy,
    error: shownError(trouble, route),
    clearError: () => setTrouble(closed),
    refreshLists,
    reload,
  };
}
