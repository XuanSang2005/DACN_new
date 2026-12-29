import { createContext, useCallback, useContext, useEffect, useMemo, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { api } from '../api/client';
import { artefactLoader } from './artefact-cache';
import type { Requirement, RunDetail, SystemInput } from '../api/types';
import { useSavedDraft } from './saved-draft';

// What every screen of one run needs: the run detail, the requirements it took (step 0), a cached
// loader for its artefacts, and what the user typed but has not sent (saved-draft.ts). The cache is dropped
// whenever the run gains a row, a revision or another state; a request that fails is sent again (artefact-cache.ts).

export interface CarriedAnswer { question: string; answer: string }

export interface Drafts {
  /** Solution Architect answers by step 1 issue id. */
  answers: Record<string, string>;
  /** The comment that goes with accepting a revision (step 9). */
  comment: string;
  /** What must change, typed on revision `base`: sent for the platform to carry out, or with a rejection. Of no use once a comment made another revision. */
  change?: { base: number; text: string };
  /** Set on a run started from another one (start-again.ts): that run, why, what a rejection said must change, and its answers. */
  carried?: { run: string; after: 'rejected' | 'failed' | 'done'; change: string; answers: CarriedAnswer[] };
}

/** Where the drafts of a run are saved, and the version of their shape. */
export const draftsOf = (caseName: string, run: string) => `${caseName}/${run}/drafts`;
export const DRAFTS_VERSION = '1';

interface RunCtx {
  caseName: string;
  run: string;
  detail: RunDetail;
  /** Null until it has been loaded, and for a run whose step 0 did not pass an input on (`inputRead` tells the two apart). */
  input: SystemInput | null;
  inputRead: boolean;
  requirement: (id: string) => Requirement | undefined;
  /** An artefact of the run by path; null when the step did not write it. */
  load: <T>(path: string) => Promise<T | null>;
  reload: () => Promise<void>;
  /** Goes to a screen of this run, e.g. go('5-interactions', 1). */
  go: (view: string, rev?: number) => void;
  /** From a stage's own address to the step it opens; the browser's Back skips the stage address. */
  redirect: (view: string) => void;
  /** Kept here, not in a screen, because only one screen is mounted at a time. */
  drafts: Drafts;
  setDrafts: Dispatch<SetStateAction<Drafts>>;
}

interface ProviderProps {
  caseName: string;
  run: string;
  detail: RunDetail;
  reload: () => Promise<void>;
  go: (view: string, rev?: number) => void;
  redirect: (view: string) => void;
  /** What of the run could not be loaded and is asked for again; null when nothing. */
  onTrouble: (message: string | null) => void;
  children: ReactNode;
}

const Ctx = createContext<RunCtx | null>(null);

export function useRun(): RunCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error('useRun outside RunProvider');
  return ctx;
}

export function RunProvider({ caseName, run, detail, reload, go, redirect, onTrouble, children }: ProviderProps) {
  const version = `${detail.summary?.rows.length ?? 0}-${detail.state}-${detail.model?.revision ?? ''}`;
  const [read, setInput] = useState<SystemInput | null | undefined>(undefined);
  const input = read ?? null;
  const [drafts, setDrafts] = useSavedDraft<Drafts>(draftsOf(caseName, run), DRAFTS_VERSION, () => ({ answers: {}, comment: '' }));

  // `version` is not read inside: a new one starts with an empty cache.
  const loader = useMemo(() => artefactLoader((path) => api.file<unknown>(caseName, run, path), onTrouble), [caseName, run, version, onTrouble]);
  const load = useCallback(<T,>(path: string) => loader.load(path) as Promise<T | null>, [loader]);
  useEffect(() => {
    loader.start();
    return () => {
      loader.stop();
      onTrouble(null);
    };
  }, [loader, onTrouble]);

  useEffect(() => {
    void load<SystemInput>('0-input/output.json').then(setInput);
  }, [load]);

  const byId = useMemo(() => {
    const all = [...(input?.functional_requirements ?? []), ...(input?.non_functional_requirements ?? []), ...(input?.constraints ?? [])];
    return new Map(all.map((r) => [r.id, r]));
  }, [input]);

  const value = useMemo<RunCtx>(
    () => ({ caseName, run, detail, input, inputRead: read !== undefined, requirement: (id) => byId.get(id), load, reload, go, redirect, drafts, setDrafts }),
    [caseName, run, detail, input, read, byId, load, reload, go, redirect, drafts, setDrafts],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
