import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { Candidate } from './useCandidate';

interface StartOptions {
  candidate: Candidate;
  onStarted: (caseName: string, run: string) => void;
  /** Reloads the case list after a case was added. */
  refresh: () => Promise<void>;
  /** The given input was saved as a case. */
  onSaved: () => void;
}

export interface Start {
  starting: boolean;
  /** Off: same case and same answers replay the cached LLM responses, so the model does not change. */
  fresh: boolean;
  setFresh: (fresh: boolean) => void;
  /** Why the last start failed; about the input it was for, so another one clears it. */
  error: string | null;
  start: () => Promise<void>;
}

/** Starts the clarify phase on the candidate; a given input is saved once as cases/<name>/input.json before its first run. */
export function useStart({ candidate, onStarted, refresh, onSaved }: StartOptions): Start {
  const { source, invalid, name } = candidate;
  const [starting, setStarting] = useState(false);
  const [fresh, setFresh] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [source, invalid]);

  const start = async () => {
    if (!source) return;
    setStarting(true);
    setError(null);
    try {
      const target = source.kind === 'case' ? source.name : name;
      if (source.kind === 'given') {
        const added = await api.addCase(name, source.raw);
        if (added.error) {
          candidate.setCheck({ ok: false, findings: added.findings });
          setError(added.error);
          return;
        }
        // Saved: from now on it is that case, so a start that fails below can be tried again from it.
        candidate.pick(target);
        onSaved();
        await refresh();
      }
      const { run } = await api.startRun(target, !fresh);
      onStarted(target, run);
    } catch (e) {
      setError((e as Error).message);
      void refresh();
    } finally {
      setStarting(false);
    }
  };
  return { starting, fresh, setFresh, error, start };
}
