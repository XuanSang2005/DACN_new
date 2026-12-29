import { useEffect, useState } from 'react';
import { api } from '../../api/client';
import type { Providers } from '../../api/types';

/** The ways to sign in; email and password only until the server says more (or when it cannot). */
export function useProviders(): Providers {
  const [providers, setProviders] = useState<Providers>({ password: true, github: false });
  useEffect(() => {
    let live = true;
    api.auth.providers()
      .then((p) => live && setProviders({ password: p.password !== false, github: p.github === true, invitation: p.invitation === true }))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return providers;
}
