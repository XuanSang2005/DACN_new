// The address of a screen: #/<case>/<run>/<view>/<rev-n>, or one of the public pages
// (#/welcome, #/login, #/signup), which are never read as a case name. Which of them is shown
// depends on the session: screenFor() below.
// #/<case>/new (or #/new before any case exists) takes a new input; #/<case>/runs lists the runs
// of the case (the history screen). Without a view, the screen
// follows the run (pipeline/views.ts). `rev-n` picks the revision of a loop step (5-7).

export interface Route {
  caseName: string | null;
  /** A run id, NEW_RUN for the screen that takes a new input, HISTORY for the list of runs, or null before one is chosen. */
  run: string | null;
  /** A view id, or 'overview' when the address names none. */
  view: string;
  rev?: number;
}

export const NEW_RUN = 'new';
export const HISTORY = 'runs';

/** The address names a screen of its own rather than one run. */
export const isRunId = (run: string | null): run is string => run !== null && run !== NEW_RUN && run !== HISTORY;

/** The path of an address without its '#/', '/' and query: '#/login?error=github' → 'login'. */
const pathOf = (hash: string) => hash.replace(/^#?\/?/, '').split('?')[0]!.replace(/\/+$/, '');

/** A segment as written when it is not valid percent-encoding: the screen then says it does not exist. */
const decode = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export function parseHash(hash: string = window.location.hash): Route {
  const [caseName, run, view, rev] = pathOf(hash).split('/').map(decode);
  if (caseName === NEW_RUN) return { caseName: null, run: NEW_RUN, view: 'overview' };
  const n = rev ? Number(rev.replace('rev-', '')) : NaN;
  return {
    caseName: caseName || null,
    run: run || null,
    view: view || 'overview',
    ...(Number.isInteger(n) && n >= 0 ? { rev: n } : {}),
  };
}

export function toHash(route: Route): string {
  const segments = [
    route.caseName ?? (route.run === NEW_RUN ? NEW_RUN : null),
    route.caseName ? route.run : null,
    route.view === 'overview' ? null : route.view,
    route.rev === undefined ? null : `rev-${route.rev}`,
  ];
  return '/' + segments.filter((s): s is string => s !== null).map(encodeURIComponent).join('/');
}

export const navigate = (route: Route) => {
  window.location.hash = toHash(route);
};

// Public pages. Signed out, the landing page is at #/ and #/welcome; any address of the studio
// shows the sign-in page in place, so signing in (again, after the session expired) returns to it.
// Signed in, #/login and #/signup go to #/, #/welcome still shows the landing page.

export const WELCOME = 'welcome';
export const LOGIN = 'login';
export const SIGNUP = 'signup';
/** First segments that are pages, not cases; a new case may not take these names. */
export const RESERVED = [NEW_RUN, HISTORY, WELCOME, LOGIN, SIGNUP];

export type Shown = 'landing' | 'login' | 'signup' | 'studio';

export interface Screen {
  shown: Shown;
  /** The `error` query of the address, e.g. 'github' after a failed GitHub sign-in. */
  error: string | null;
  /** The address to replace this one with, or null to stay. */
  redirect: string | null;
  /** True when the sign-in page stands in for an address of the studio. */
  inPlace: boolean;
}

export function screenFor(hash: string, signedIn: boolean): Screen {
  const path = pathOf(hash);
  const error = new URLSearchParams(hash.split('?')[1] ?? '').get('error');
  const screen = (shown: Shown, extra: Partial<Screen> = {}): Screen => ({ shown, error: null, redirect: null, inPlace: false, ...extra });
  if (path === WELCOME) return screen('landing');
  if (path === LOGIN || path === SIGNUP) return signedIn ? screen('studio', { redirect: '/' }) : screen(path, { error });
  if (signedIn) return screen('studio');
  return path === '' ? screen('landing') : screen('login', { inPlace: true });
}

/** Leaves the address and lands on another one, without a history entry. */
export const replaceHash = (hash: string) => {
  window.location.replace(`#${hash}`);
};

/** From an address that only leads on (a case, a stage) to the screen it opens: the browser's Back skips it. */
export const redirect = (route: Route) => replaceHash(toHash(route));
