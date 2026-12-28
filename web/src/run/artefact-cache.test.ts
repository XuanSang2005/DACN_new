import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import { artefactLoader } from './artefact-cache';

/** Waits only as long as the test says, and remembers how long it was asked to wait. */
function clock() {
  const asked: number[] = [];
  let go: () => void = () => undefined;
  return {
    asked,
    wait: (ms: number) => {
      asked.push(ms);
      return new Promise<void>((resolve) => { go = resolve; });
    },
    /** Ends the wait, and lets the next try run. */
    tick: async () => {
      go();
      await new Promise((resolve) => setTimeout(resolve));
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe('artefactLoader', () => {
  it('loads a path once and hands out the same answer after that, to callers that ask while it is in flight too', async () => {
    const fetch = vi.fn(async (path: string) => `body of ${path}`);
    const { load } = artefactLoader(fetch, () => undefined);
    expect(await Promise.all([load('a.json'), load('a.json')])).toEqual(['body of a.json', 'body of a.json']);
    expect(await load('a.json')).toBe('body of a.json');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not take a failed request for an artefact that was not written: it asks again until there is an answer', async () => {
    const { wait, tick, asked } = clock();
    const answers: (string | null | Error)[] = [new ApiError('HTTP 500 for a.json', 500), new TypeError('Failed to fetch'), 'body'];
    const said: (string | null)[] = [];
    const { load } = artefactLoader(async () => {
      const next = answers.shift()!;
      if (next instanceof Error) throw next;
      return next;
    }, (message) => said.push(message), wait);
    let got: unknown = 'nothing yet';
    void load('a.json').then((value) => { got = value; });
    await settle();
    expect([got, said]).toEqual(['nothing yet', ['HTTP 500 for a.json.']]);
    await tick();
    expect([got, said]).toEqual(['nothing yet', ['HTTP 500 for a.json.', 'The server cannot be reached.']]);
    await tick();
    expect([got, said]).toEqual(['body', ['HTTP 500 for a.json.', 'The server cannot be reached.', null]]);
    expect(asked).toEqual([2000, 4000]);
  });

  it('answers null at once for an artefact the step did not write', async () => {
    expect(await artefactLoader(async () => null, () => undefined).load('a.json')).toBeNull();
  });

  it('says that all is well only when everything that failed has been loaded', async () => {
    const { wait, tick } = clock();
    const down = new Set(['a', 'b']);
    const said: (string | null)[] = [];
    const { load } = artefactLoader(async (path) => {
      if (down.has(path)) throw new ApiError(`HTTP 500 for ${path}`, 500);
      return path;
    }, (message) => said.push(message), wait);
    void load('a');
    await settle();
    void load('b');
    await settle();
    down.delete('b');
    await tick(); // the last wait is b's
    expect(said).toEqual(['HTTP 500 for a.', 'HTTP 500 for b.']);
  });

  it('stops asking once nobody waits, and goes on when somebody does again', async () => {
    const { wait, tick } = clock();
    const said: (string | null)[] = [];
    const fetch = vi.fn(async () => { throw new ApiError('HTTP 500 for a', 500); });
    const loader = artefactLoader(fetch, (message) => said.push(message), wait);
    void loader.load('a');
    await settle();
    // React's StrictMode takes a component out and puts it back at once.
    loader.stop();
    loader.start();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(2);
    loader.stop();
    await tick();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(said).toHaveLength(2);
    loader.start();
    void loader.load('a');
    await settle();
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
