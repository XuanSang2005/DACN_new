import { useCallback, useEffect, useState } from 'react';
import { api, ApiError, setUnauthorizedHandler } from '../api/client';
import type { User } from '../api/types';
import { dropAllDrafts } from '../run/saved-draft';

// Who is signed in. /api/auth/me is asked once; after that the session changes only by signing in,
// signing out, or a request that answers 401 (the session expired or was revoked on the server).

export type Session =
  | { status: 'loading' }
  /** `expired`: the user was signed in and a request found the session gone. */
  | { status: 'signed-out'; expired: boolean }
  | { status: 'signed-in'; user: User };

export interface SessionApi {
  session: Session;
  /** Set when /api/auth/me failed for another reason than 401 (the server is down). */
  error: string | null;
  signIn: (user: User) => void;
  /**
   * Ends the session on the server; signed out here even when that request fails. `before` runs
   * just before the state changes (to move the address in the same render).
   */
  signOut: (before?: () => void) => Promise<void>;
}

export function useSession(): SessionApi {
  const [session, setSession] = useState<Session>({ status: 'loading' });
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    api.auth.me()
      .then(({ user }) => live && setSession({ status: 'signed-in', user }))
      .catch((e: unknown) => {
        if (!live) return;
        if (!(e instanceof ApiError && e.status === 401)) setError((e as Error).message);
        setSession({ status: 'signed-out', expired: false });
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => setSession((s) => (s.status === 'signed-in' ? { status: 'signed-out', expired: true } : s)));
    return () => setUnauthorizedHandler(null);
  }, []);

  const signIn = useCallback((user: User) => {
    setError(null);
    setSession({ status: 'signed-in', user });
  }, []);

  const signOut = useCallback(async (before?: () => void) => {
    try {
      await api.auth.logout();
    } catch {
      // The cookie is gone or the server is down: either way nobody is signed in here any more.
    }
    dropAllDrafts(); // the next person in this tab does not get what was typed here
    before?.();
    setSession({ status: 'signed-out', expired: false });
  }, []);

  return { session, error, signIn, signOut };
}
