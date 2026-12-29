import { useState } from 'react';

// The invitation code of a sign-up (SIGNUP_CODE of the server). One field for the email form and for GitHub, because both need it.

export interface Invitation {
  /** The sign-up takes a code: the server said so, or refused a sign-up for want of one. */
  asked: boolean;
  code: string;
  setCode: (code: string) => void;
  /** What is wrong with the code, shown under its field. */
  error: string | null;
  /** Says what is wrong with the code and puts the cursor into its field. */
  refuse: (message: string) => void;
  /** A new try: what was wrong with the last one no longer counts. */
  retry: () => void;
}

export function useInvitation(needed: boolean): Invitation {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [refused, setRefused] = useState(false);
  return {
    asked: needed || refused,
    code,
    setCode,
    error,
    refuse: (message) => {
      setError(message);
      setRefused(true);
      document.getElementById('auth-code')?.focus();
    },
    retry: () => setError(null),
  };
}
