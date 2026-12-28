import { ApiError } from '../api/client';
import type { Latest } from '../ui/latest';
import { isRunId, type Route } from './routes';

// What useAppData.ts loads is stored with the address it was loaded for, and shown only while the
// address is still that one: after a switch from run A to run B, nothing of A reaches B's screens
// (nor A's revision or issue ids B's buttons would post), and nothing of A takes the place of B's data.

/** Something loaded for one address; `missing` when the server says it does not exist. */
export interface Keyed<T> {
  key: string;
  value: T | null;
  missing: boolean;
}

/** The key of the run in the address, or null when the address names no run. */
export const runKey = (caseName: string | null, run: string | null): string | null =>
  caseName && isRunId(run) ? `${caseName}/${run}` : null;

/** What was loaded, when it was loaded for `key`; null otherwise. */
export const shownFor = <T>(loaded: Keyed<T> | null, key: string | null): Keyed<T> | null =>
  loaded !== null && key !== null && loaded.key === key ? loaded : null;

/** The server does not know the case or run the address names (400: a name it would never accept). */
export const isNotFound = (cause: unknown) => cause instanceof ApiError && (cause.status === 404 || cause.status === 400);

/**
 * One request for what an address shows. Its answer counts only while that address is open: a reload that run A's screen asked
 * for can end after the user has opened run B. Among the answers for the open address the newest wins (ui/latest.ts). Rejects
 * as the request did, so polling waits longer.
 */
export async function loadFor<T>(ask: () => Promise<T>, latest: Latest, isOpen: () => boolean, on: { value: (value: T) => void; error: (cause: unknown) => void }): Promise<void> {
  if (!isOpen()) return;
  const apply = latest.begin();
  try {
    const value = await ask();
    if (isOpen()) apply(() => on.value(value));
  } catch (cause) {
    if (isOpen()) apply(() => on.error(cause));
    throw cause;
  }
}

/** What the frame loads: the list of cases (on every page), the runs of the case in the address, the run in the address. */
export type Source = 'cases' | 'runs' | 'detail';
export type Page = Pick<Route, 'caseName' | 'run'>;
/** What `from` loads for a page; null when it loads nothing there. */
const keyOf = (from: Source, { caseName, run }: Page): string | null => (from === 'cases' ? '' : from === 'runs' ? caseName : runKey(caseName, run));

export interface PageError {
  from: Source;
  /** What could not be loaded (keyOf). */
  key: string | null;
  message: string;
}

/** The last failure that has not been made good, and the one the user closed. */
export interface Trouble {
  error: PageError | null;
  closed: PageError | null;
}

export const CALM: Trouble = { error: null, closed: null };
export const failed = (trouble: Trouble, from: Source, page: Page, message: string): Trouble => ({ ...trouble, error: { from, key: keyOf(from, page), message } });
/** What failed has been answered: the error is over, and the next one is news again. */
export const answered = (trouble: Trouble, from: Source): Trouble => (trouble.error?.from === from ? CALM : trouble);
export const closed = (trouble: Trouble): Trouble => ({ ...trouble, closed: trouble.error });

/** The failure that is about this page: it is asked for again until it is answered. */
export const openError = ({ error }: Trouble, page: Page): PageError | null => (error && error.key === keyOf(error.from, page) ? error : null);

/** Its text, unless the user closed it: then it stays closed while polling meets the same failure again. */
export function shownError(trouble: Trouble, page: Page): string | null {
  const error = openError(trouble, page);
  const hidden = trouble.closed;
  return !error || (hidden && hidden.key === error.key && hidden.message === error.message) ? null : error.message;
}
