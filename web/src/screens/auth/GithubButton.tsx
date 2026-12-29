import { useState } from 'react';
import { api } from '../../api/client';
import { NO_CODE, refusalOf } from './messages';
import type { Invitation } from './useInvitation';

// "Continue with GitHub": a link the browser follows. With an invitation code to give it is a button that sends the code first
// and goes where the answer says, so the code never stands in an address. Without GitHub on this server it is disabled, with the
// reason (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET unset).

const LOOK = 'inline-flex h-[42px] w-full items-center justify-center gap-2.5 rounded-[2px] border-[1.5px] font-semibold';
const ON = 'border-ink bg-ink text-white no-underline hover:bg-ink-2';

export function GithubButton({ offered, invitation }: { offered: boolean; invitation: Invitation }) {
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sendCode = async () => {
    setError(null);
    invitation.retry();
    const code = invitation.code.trim();
    if (code === '') return invitation.refuse(NO_CODE.message);
    setSending(true);
    try {
      window.location.assign((await api.auth.githubSignup(code)).url);
    } catch (cause) {
      const { field, message } = refusalOf(cause);
      if (field === 'code') invitation.refuse(message);
      else setError(message);
    } finally {
      setSending(false);
    }
  };

  if (!offered) {
    return (
      <div>
        <button type="button" disabled aria-describedby="github-off" className={`${LOOK} border-line bg-wash text-muted`}>
          <GitHubMark />Continue with GitHub
        </button>
        <p id="github-off" className="m-0 mt-1.5 font-mono text-tag text-muted">GitHub sign-in is not set up on this server yet.</p>
      </div>
    );
  }
  if (!invitation.asked) return <a href={api.auth.githubUrl} className={`${LOOK} ${ON}`}><GitHubMark />Continue with GitHub</a>;
  return (
    <div>
      <button type="button" disabled={sending} onClick={() => void sendCode()} className={`${LOOK} ${ON}`}>
        <GitHubMark />{sending ? 'Checking the code…' : 'Continue with GitHub'}
      </button>
      {error && <p role="alert" className="m-0 mt-1.5 text-meta text-bad">{error}</p>}
    </div>
  );
}

const GitHubMark = () => (
  <svg aria-hidden viewBox="0 0 16 16" className="size-4 fill-current">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
);
