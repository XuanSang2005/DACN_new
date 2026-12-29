import { useCallback, useEffect, useState } from 'react';
import { api, problemOf } from '../api/client';
import type { QuantumStatus } from '../api/types';
import { revising } from '../pipeline/status';
import { useLatest } from '../ui/latest';
import { usePolling } from '../ui/usePolling';
import { useRun } from './context';

// GET .../quantum for the run on screen. The run detail does not carry stage 4.5, but the track (4.5 and 4.6
// stations) and the 4.5 and 4.6 screens all read it, so app/RunScreen.tsx holds it once and passes it down.
// Fetched when the run has a model and again when its revision or reviews change; the 4.5 screen replaces
// it with the status every action answers with. Answers that come back out of order are dropped (ui/latest.ts),
// so a slow GET never overwrites an action's answer. One that failed is sent again until it is answered.

/** How often a status that could not be loaded is asked for again. */
export const RETRY = { everyMs: 8000, maxMs: 30_000 };

export interface QuantumData {
  status: QuantumStatus | null;
  loadError: string | null;
  /** False while the status is being fetched; 4.7 and 4.8 wait for it, since they read the 4.5 selection. */
  settled: boolean;
  set: (status: QuantumStatus) => void;
  refresh: () => Promise<void>;
}

export function useQuantumStatus(): QuantumData {
  const { caseName, run, detail } = useRun();
  const latest = useLatest();
  const [status, setStatus] = useState<QuantumStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const revision = detail.model?.revision ?? null;
  const reviews = detail.reviews.length;
  // While a comment is made into another revision, what was confirmed on this one still stands.
  const ready = revision !== null && (detail.state !== 'running' || revising(detail));

  const refresh = useCallback(async () => {
    const apply = latest.begin();
    try {
      const next = await api.quantum(caseName, run);
      apply(() => {
        setStatus(next);
        setLoadError(null);
      });
    } catch (cause) {
      apply(() => setLoadError(problemOf(cause)));
    }
  }, [caseName, run, latest]);

  useEffect(() => {
    latest.now(() => {
      setStatus(null);
      setLoadError(null);
    });
    if (ready) void refresh();
  }, [refresh, latest, ready, revision, reviews]);

  usePolling(refresh, ready && loadError !== null, RETRY);

  const set = useCallback((next: QuantumStatus) => latest.now(() => {
    setStatus(next);
    setLoadError(null);
  }), [latest]);

  return { status, loadError, settled: !ready || status !== null || loadError !== null, set, refresh };
}
