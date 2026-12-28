import { api } from '../../api/client';
import type { User } from '../../api/types';
import { Logo } from '../../ui';
import { CredentialsForm } from './CredentialsForm';
import { queryMessage, type Mode } from './messages';
import { useProviders } from './useProviders';

// Sign in (#/login) and sign up (#/signup): one sheet in the middle of the drafting paper, with
// GitHub above the email form: a link when the server offers it, a disabled button with the reason
// when it does not (GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET unset).

export interface AuthLinks { landing: string; login: string; signup: string }

interface AuthScreenProps {
  mode: Mode;
  /** The `error` query of the address ('github' or 'github-email' after a GitHub sign-in that failed, messages.ts). */
  error: string | null;
  /** Why the page is shown, e.g. the session expired; null for a plain visit. */
  notice: string | null;
  links: AuthLinks;
  onSignedIn: (user: User) => void;
}

const TEXT: Record<Mode, { strip: string; title: string; lead: string; other: string; otherLink: string }> = {
  login: { strip: 'Sign in', title: 'Welcome back', lead: 'Sign in to your cases and runs.', other: 'No account yet?', otherLink: 'Create one' },
  signup: { strip: 'Create account', title: 'Start your first run', lead: 'Free. Your cases and runs are visible to you only.', other: 'Already have an account?', otherLink: 'Sign in' },
};

export function AuthScreen({ mode, error, notice, links, onSignedIn }: AuthScreenProps) {
  const providers = useProviders();
  const t = TEXT[mode];
  const problem = queryMessage(error);

  return (
    <div className="flex min-h-full flex-col items-center px-4 py-8 sm:py-14">
      <a href={links.landing} className="mb-6 flex items-center gap-2.5 no-underline">
        <Logo />
        <span className="text-[16px] font-semibold tracking-[-0.01em]">Component Model Studio</span>
      </a>
      <main className="w-full max-w-[420px]">
        <section aria-labelledby="auth-title" className="border-[1.5px] border-ink bg-sheet shadow-[8px_8px_0_var(--color-shade)]">
          <div className="flex items-center justify-between gap-3 bg-ink px-3.5 py-1.5 font-mono text-tag uppercase tracking-[0.07em] text-white">
            <span>{t.strip}</span>
          </div>
          <div className="grid gap-5 p-5 sm:p-7">
            <div>
              <h1 id="auth-title" className="m-0 text-title font-semibold tracking-[-0.02em]">{t.title}</h1>
              <p className="m-0 mt-1 text-ink-2">{t.lead}</p>
            </div>
            {(notice || problem) && (
              <p role="alert" className="m-0 rounded-[2px] border border-wait bg-wait-soft px-3 py-2 text-ink">{problem ?? notice}</p>
            )}
            {providers.github ? (
              <a href={api.auth.githubUrl} className={`${GITHUB} border-ink bg-ink text-white no-underline hover:bg-ink-2`}>
                <GitHubMark />Continue with GitHub
              </a>
            ) : (
              <div>
                <button type="button" disabled aria-describedby="github-off" className={`${GITHUB} border-line bg-wash text-muted`}>
                  <GitHubMark />Continue with GitHub
                </button>
                <p id="github-off" className="m-0 mt-1.5 font-mono text-tag text-muted">GitHub sign-in is not set up on this server yet.</p>
              </div>
            )}
            <div aria-hidden className="flex items-center gap-3 font-mono text-tag uppercase tracking-[0.07em] text-muted">
              <span className="h-px flex-1 bg-line" />or with email<span className="h-px flex-1 bg-line" />
            </div>
            <CredentialsForm key={mode} mode={mode} onSignedIn={onSignedIn} />
          </div>
          <p className="m-0 border-t border-line px-5 py-3.5 text-center text-ink-2 sm:px-7">
            {t.other}{' '}
            <a href={mode === 'login' ? links.signup : links.login} className="font-semibold text-accent underline underline-offset-2">{t.otherLink}</a>
          </p>
        </section>
        <p className="m-0 mt-5 text-center">
          <a href={links.landing} className="font-mono text-meta text-ink-2 underline underline-offset-2 hover:text-ink">← Back to the home page</a>
        </p>
      </main>
    </div>
  );
}

const GITHUB = 'inline-flex h-[42px] w-full items-center justify-center gap-2.5 rounded-[2px] border-[1.5px] font-semibold';

const GitHubMark = () => (
  <svg aria-hidden viewBox="0 0 16 16" className="size-4 fill-current">
    <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
  </svg>
);
