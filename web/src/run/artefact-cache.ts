import { problemOf } from '../api/client';

// The artefacts of one run, loaded once per path. A request that fails does not say that the step wrote nothing: it is sent
// again, after 2 s and then twice as long each time, and whoever waits for the path waits on. `onTrouble` hears what could
// not be loaded, and null once all of it has been.

const FIRST_WAIT = 2000;
const LONGEST_WAIT = 16_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface ArtefactLoader<T> {
  /** Settles only with an answer: the artefact, or null when the step did not write it. */
  load: (path: string) => Promise<T>;
  /** Nobody waits any more: what failed is not asked for again. */
  stop: () => void;
  start: () => void;
}

export function artefactLoader<T>(fetch: (path: string) => Promise<T>, onTrouble: (message: string | null) => void, wait: (ms: number) => Promise<void> = sleep): ArtefactLoader<T> {
  const cache = new Map<string, Promise<T>>();
  const failing = new Set<string>();
  let live = true;

  const untilAnswered = async (path: string): Promise<T> => {
    for (let ms = FIRST_WAIT; live; ms = Math.min(ms * 2, LONGEST_WAIT)) {
      try {
        const answer = await fetch(path);
        if (failing.delete(path) && failing.size === 0 && live) onTrouble(null);
        return answer;
      } catch (cause) {
        if (!live) break;
        failing.add(path);
        onTrouble(problemOf(cause));
      }
      await wait(ms);
    }
    cache.delete(path);
    return new Promise<never>(() => undefined);
  };

  return {
    load: (path) => {
      const hit = cache.get(path);
      if (hit) return hit;
      const loading = untilAnswered(path);
      cache.set(path, loading);
      return loading;
    },
    stop: () => {
      live = false;
    },
    start: () => {
      live = true;
    },
  };
}
