// What the sign-in and sign-up pages say when something goes wrong. Pure, so it is tested.

export type Mode = 'login' | 'signup';
export type FieldName = 'code' | 'email' | 'password' | 'name';

/** A refusal shown on the form: under one field when the server blamed one, else above the button. */
export interface Refusal { field: FieldName | null; message: string }

const FIELDS: FieldName[] = ['code', 'email', 'password', 'name'];

const FALLBACK: Record<number, string> = {
  400: 'Check the fields and try again.',
  401: 'The email or password is not right.',
  409: 'An account with this email already exists. Sign in instead.',
  429: 'Too many attempts. Wait a minute and try again.',
};

/** The message for the `error` query of #/login and #/signup (set by the server after GitHub). */
export function queryMessage(error: string | null): string | null {
  if (error === null || error === '') return null;
  if (error === 'github') return 'GitHub sign-in failed. Try again or use email and password.';
  if (error === 'github-email') return 'An account with the email of your GitHub account already exists. Sign in with its email and password.';
  if (error === 'github-invitation') return 'There is no account for your GitHub user yet. Enter the invitation code below, then continue with GitHub.';
  return 'Sign-in failed. Try again.';
}

/** Turns what a failed request threw into what the form shows. */
export function refusalOf(e: unknown): Refusal {
  const status = typeof (e as { status?: unknown })?.status === 'number' ? (e as { status: number }).status : null;
  if (status === null) {
    // fetch rejects with a TypeError when the server cannot be reached.
    return { field: null, message: e instanceof TypeError ? 'Could not reach the server. Check the connection and try again.' : String((e as Error)?.message ?? e) };
  }
  const raw = (e as { message?: unknown }).message;
  const message = typeof raw === 'string' && raw !== '' && !raw.startsWith('HTTP ') ? raw : FALLBACK[status] ?? `The server answered ${status}. Try again.`;
  const field = (e as { field?: unknown }).field;
  return { field: status === 400 && FIELDS.includes(field as FieldName) ? (field as FieldName) : null, message };
}

export const NO_CODE: Refusal = { field: 'code', message: 'Enter the invitation code.' };

/** Fields the browser would let through but the server would refuse anyway. `code` is left out where no invitation code is asked for. */
export function missing(mode: Mode, values: { code?: string | undefined; email: string; password: string }): Refusal | null {
  if (values.code !== undefined && values.code.trim() === '') return NO_CODE;
  if (values.email.trim() === '') return { field: 'email', message: 'Enter your email.' };
  if (values.password === '') return { field: 'password', message: mode === 'signup' ? 'Choose a password.' : 'Enter your password.' };
  return null;
}
