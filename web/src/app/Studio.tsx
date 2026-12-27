import { useCallback, useEffect, useMemo, useState } from 'react';
import { Track } from '../layout/Track';
import { fmtRun } from '../pipeline/format';
import { buildTrack } from '../pipeline/track';
import { RunProvider } from '../run/context';
import { HistoryScreen } from '../screens/history/HistoryScreen';
import { NewRunScreen } from '../screens/new-run/NewRunScreen';
import type { User } from '../api/types';
import { Button, Spinner } from '../ui';
import { Header } from './Header';
import { NotFound } from './NotFound';
import { HISTORY, isRunId, NEW_RUN, navigate, parseHash, redirect, toHash, type Route } from './routes';
import { RunScreen } from './RunScreen';
import { useAppData } from './useAppData';

// The studio, for a signed-in user: the header, the track of the whole journey from an input to
// the deployment diagram, and under it one screen at a time. The address picks the screen
// (routes.ts): the new-run screen takes an input, the history screen lists the runs of a case,
// every other screen belongs to a run (RunScreen.tsx).

export function Studio({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [route, setRoute] = useState<Route>(() => parseHash());
  const data = useAppData(route);
  const { cases, runs, runsLoaded, detail, missing, job, external, serverBusy } = data;
  const { caseName, run } = route;
  const isNew = run === NEW_RUN;
  const isHistory = run === HISTORY;
  /** The run viewed last in this case, marked on the history screen. */
  const [lastRun, setLastRun] = useState<{ caseName: string; run: string } | null>(null);
  useEffect(() => {
    if (caseName && isRunId(run)) setLastRun({ caseName, run });
  }, [caseName, run]);
  /** Results of the run on screen that could not be loaded yet (run/artefact-cache.ts). */
  const [unread, setUnread] = useState<string | null>(null);
  /** Requirements of the input on the new-run screen, for step 0 on the track. */
  const [newTotal, setNewTotal] = useState<number | null>(null);

  useEffect(() => {
    const onHash = () => setRoute(parseHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // No case in the address: the first one, or the new-run screen when there is none.
  useEffect(() => {
    if (caseName || isNew || cases === null) return;
    redirect(cases[0] ? { caseName: cases[0].name, run: null, view: 'overview' } : { caseName: null, run: NEW_RUN, view: 'overview' });
  }, [caseName, isNew, cases]);

  // No run in the address: the latest finished run of the case, or the new-run screen when it has none.
  useEffect(() => {
    if (!caseName || run || !runsLoaded) return;
    const pick = runs.find((r) => r.state === 'done' && r.revision !== null) ?? runs[0];
    redirect({ caseName, run: pick?.run ?? NEW_RUN, view: 'overview' });
  }, [caseName, run, runs, runsLoaded]);

  const go = useCallback((view: string, rev?: number) => navigate({ caseName, run, view, ...(rev === undefined ? {} : { rev }) }), [caseName, run]);
  const leadOn = useCallback((view: string) => redirect({ caseName, run, view }), [caseName, run]);
  const newTrack = useMemo(() => buildTrack(null, 'new', newTotal), [newTotal]);
  const busy = external ? `run-case ${external} is running outside the UI; wait for it to finish before starting a new run.`
    : job ? `A job is running: ${job.caseName} · ${fmtRun(job.runId)}.`
    : serverBusy ? 'Another run is in progress; try again in a moment.'
    : null;

  return (
    <div className="flex h-full min-h-[560px] flex-col">
      <Header route={route} cases={cases ?? []} runs={runs} state={detail?.state ?? null} job={job} lastRun={lastRun?.caseName === caseName ? lastRun.run : null}
        user={user} onSignOut={onSignOut} />
      {(data.error ?? unread) && (
        <div role="alert" className="flex flex-none items-center justify-between gap-3 border-b border-bad bg-bad-soft px-4 py-2 text-bad sm:px-7">
          {data.error ?? `Some results of this run could not be loaded: ${unread}`} Trying again…
          {data.error && <Button size="sm" variant="quiet" onClick={data.clearError}>Close</Button>}
        </div>
      )}
      {external && !isNew && !isHistory && (
        <div className="flex-none border-b border-wait bg-wait-soft px-4 py-2 text-ink sm:px-7">
          run-case <code className="font-mono">{external}</code> is running outside the UI; wait for it to finish before starting a new run.
        </div>
      )}

      {isNew ? (
        <>
          <Track model={newTrack} onPick={() => undefined} />
          <NewRunScreen cases={cases ?? []} caseName={caseName} busy={busy} onTotal={setNewTotal} refresh={data.refreshLists}
            onStarted={(startedCase, startedRun) => navigate({ caseName: startedCase, run: startedRun, view: 'overview' })} />
        </>
      ) : missing && caseName ? (
        <NotFound caseName={caseName} run={missing === 'run' ? run : null} />
      ) : isHistory && caseName ? (
        <HistoryScreen caseName={caseName} runs={runs} current={lastRun?.caseName === caseName ? lastRun.run : null}
          href={(id) => `#${toHash({ caseName, run: id, view: 'overview' })}`} newRunHref={`#${toHash({ caseName, run: NEW_RUN, view: 'overview' })}`} />
      ) : detail && caseName && run ? (
        <RunProvider key={`${caseName}/${run}`} caseName={caseName} run={run} detail={detail} reload={data.reload} go={go} redirect={leadOn} onTrouble={setUnread}>
          <RunScreen view={route.view} rev={route.rev} />
        </RunProvider>
      ) : (
        <div className="grid flex-1 place-content-center p-10 text-ink-2"><span className="inline-flex items-center gap-2"><Spinner />Loading…</span></div>
      )}
    </div>
  );
}
