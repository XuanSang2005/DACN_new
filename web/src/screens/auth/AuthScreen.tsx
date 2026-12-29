import type { User } from '../../api/types';
import { Logo } from '../../ui';
import { CredentialsForm } from './CredentialsForm';
import { Field } from './Field';
import { GithubButton } from './GithubButton';
import { queryMessage, type Mode } from './messages';
import { useInvitation } from './useInvitation';
import { useProviders } from './useProviders';

// Sign in (#/login) and sign up (#/signup): one sheet in the middle of the drafting paper, with GitHub above the email form. On
// a server that asks new accounts for an invitation code, its field stands above both on the sign-up page.

export interface AuthLinks { landing: string; login: string; signup: string }

interface AuthScreenProps {
  mode: Mode;
  /** The `error` query of the address ('github', 'github-email' or 'github-invitation' after a GitHub sign-in that failed, messages.ts). */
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
  const invitation = useInvitation(mode === 'signup' && (providers.invitation === true || error === 'github-invitation'));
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
            {invitation.asked && (
              <Field id="auth-code" label="Invitation code" note="New accounts on this server are by invitation. The person who runs it gives you the code."
                required autoComplete="off" autoCapitalize="none" spellCheck={false} value={invitation.code} onValue={invitation.setCode} error={invitation.error} />
            )}
            <GithubButton offered={providers.github} invitation={invitation} />
            <div aria-hidden className="flex items-center gap-3 font-mono text-tag uppercase tracking-[0.07em] text-muted">
              <span className="h-px flex-1 bg-line" />or with email<span className="h-px flex-1 bg-line" />
            </div>
            <CredentialsForm key={mode} mode={mode} invitation={invitation} onSignedIn={onSignedIn} />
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
