import { describe, expect, it } from 'vitest';
import { ApiError } from '../api/client';
import { createLatest } from '../ui/latest';
import { answered, CALM, closed, failed, isNotFound, loadFor, openError, runKey, shownError, shownFor, type Keyed, type Source } from './route-data';

describe('route data', () => {
  const runA: Keyed<string> = { key: 'clinic/A', value: 'detail of A', missing: false };

  it('keys a run by case and run, and nothing for the screens that are not one run', () => {
    expect(runKey('clinic', 'A')).toBe('clinic/A');
    expect(runKey('clinic', 'new')).toBeNull();
    expect(runKey('clinic', 'runs')).toBeNull();
    expect(runKey(null, 'A')).toBeNull();
  });

  it('shows what was loaded only for the address it was loaded for', () => {
    expect(shownFor(runA, 'clinic/A')).toBe(runA);
    expect(shownFor(runA, 'clinic/B')).toBeNull();
    expect(shownFor(runA, 'mama-crm/A')).toBeNull();
    expect(shownFor(runA, null)).toBeNull();
    expect(shownFor(null, 'clinic/A')).toBeNull();
  });

  it('reads 404 and 400 as an address that names nothing, other failures as errors', () => {
    expect(isNotFound(new ApiError('run not found', 404))).toBe(true);
    expect(isNotFound(new ApiError('bad name', 400))).toBe(true);
    expect(isNotFound(new ApiError('down', 500))).toBe(false);
    expect(isNotFound(new Error('Failed to fetch'))).toBe(false);
  });
});

describe('the error of a page', () => {
  const A = { caseName: 'clinic', run: 'A' };
  const B = { caseName: 'clinic', run: 'B' };
  const NEW = { caseName: 'clinic', run: 'new' };
  const OTHER = { caseName: 'biking2', run: 'A' };
  const down = (from: Source, message = 'HTTP 500') => failed(CALM, from, A, message);

  it('is about what could not be loaded: a run, the runs of a case, or the list of cases that every page shows', () => {
    const shownOn = (from: Source) => [A, B, NEW, OTHER].map((page) => shownError(down(from), page));
    expect(shownOn('detail')).toEqual(['HTTP 500', null, null, null]);
    expect(shownOn('runs')).toEqual(['HTTP 500', 'HTTP 500', 'HTTP 500', null]);
    expect(shownOn('cases')).toEqual(['HTTP 500', 'HTTP 500', 'HTTP 500', 'HTTP 500']);
  });

  it('is asked for again while it is about the open page, also when the user has closed it', () => {
    expect(openError(closed(down('detail')), A)).toMatchObject({ from: 'detail' });
    expect(openError(down('detail'), B)).toBeNull();
    expect(openError(CALM, A)).toBeNull();
  });

  it('stays closed when polling meets the same failure again, and is shown when it is another one', () => {
    const quiet = closed(down('detail'));
    expect(shownError(quiet, A)).toBeNull();
    expect(shownError(failed(quiet, 'detail', A, 'HTTP 500'), A)).toBeNull();
    expect(shownError(failed(quiet, 'detail', A, 'HTTP 502'), A)).toBe('HTTP 502');
  });

  it('goes away when what failed is answered again, not when something else is', () => {
    const trouble = down('runs');
    expect(answered(trouble, 'cases')).toBe(trouble);
    expect(answered(trouble, 'runs')).toEqual(CALM);
    // A later outage is shown again, although the user closed the first one with the same words.
    expect(shownError(failed(answered(closed(trouble), 'runs'), 'runs', A, 'HTTP 500'), A)).toBe('HTTP 500');
  });
});

describe('loadFor', () => {
  /** A request that answers when told to. */
  const later = <T,>() => {
    let done!: (value: T) => void;
    let fail!: (cause: unknown) => void;
    const promise = new Promise<T>((resolve, reject) => { done = resolve; fail = reject; });
    return { ask: () => promise, done, fail };
  };

  it('keeps the data of the open run when a reload of the run the user has left comes back', async () => {
    const latest = createLatest();
    let open = 'clinic/A';
    let shown: string | null = null;
    const load = (key: string, ask: () => Promise<string>) => loadFor(ask, latest, () => open === key, { value: (v) => { shown = v; }, error: () => { shown = 'error'; } });

    const review = later<string>();
    const reloadOfA = load('clinic/A', review.ask); // sent while A is open
    open = 'clinic/B';
    await load('clinic/B', async () => 'detail of B');
    review.done('detail of A');
    await reloadOfA;
    expect(shown).toBe('detail of B');

    // And one that starts after the user has left asks nothing.
    let asked = false;
    await load('clinic/A', async () => { asked = true; return 'detail of A'; });
    expect([asked, shown]).toEqual([false, 'detail of B']);
  });

  it('does not let the late answer for A push out the answer for B that is still on its way', async () => {
    const latest = createLatest();
    let open = 'A';
    let shown: string | null = null;
    const load = (key: string, ask: () => Promise<string>) => loadFor(ask, latest, () => open === key, { value: (v) => { shown = v; }, error: () => { shown = 'error'; } });
    const a = later<string>();
    const b = later<string>();
    const first = load('A', a.ask);
    open = 'B';
    const second = load('B', b.ask);
    a.done('A');
    await first;
    b.done('B');
    await second;
    expect(shown).toBe('B');
  });

  it('hands on a failure of the open address only, and still rejects so that polling waits longer', async () => {
    let open = true;
    const seen: unknown[] = [];
    const load = (cause: unknown) => loadFor(async () => { throw cause; }, createLatest(), () => open, { value: () => undefined, error: (c) => seen.push(c) });
    await expect(load('down')).rejects.toBe('down');
    const slow = later<string>();
    const left = loadFor(slow.ask, createLatest(), () => open, { value: () => undefined, error: (c) => seen.push(c) });
    open = false;
    slow.fail('late');
    await expect(left).rejects.toBe('late');
    expect(seen).toEqual(['down']);
  });
});
