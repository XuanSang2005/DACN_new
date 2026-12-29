import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { clientIp, type LoginLimiter } from './rate-limit.js';

// The invitation code (docs/adr/0022-invitation-code-and-daily-limits.md): with SIGNUP_CODE set, a new account needs it, by
// email and with GitHub. It arrives in the body of a POST and goes no further. What a sign-in takes along to GitHub instead is a
// mark on its state, signed with a key of this process: the code itself is in no address, no cookie and no log.

/** SIGNUP_CODE, or null: anyone may sign up. */
export const signupCodeFromEnv = (env: NodeJS.ProcessEnv = process.env): string | null => env.SIGNUP_CODE?.trim() || null;

/** The code as it was meant, however it was copied or typed. */
const plain = (code: string) => code.trim().normalize('NFC');
const digest = (text: string) => createHash('sha256').update(text).digest();
/** Takes the same time wherever the two differ, and whatever their lengths. */
const same = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

export class Invitation {
  /** New at every start of the server: a mark from before is worth nothing. */
  private readonly key = randomBytes(32);

  /** `limiter` counts the wrong codes of an address. */
  constructor(private readonly code: string | null, private readonly limiter: LoginLimiter) {}

  /** A new account needs the code. */
  get needed(): boolean {
    return this.code !== null;
  }

  /** The answer to a sign-up without the right code; null when it may go on. An address that guessed too often is not told any more. */
  refusal(c: Context, given: unknown): Response | null {
    if (this.code === null) return null;
    const code = typeof given === 'string' ? plain(given) : '';
    if (code === '') return c.json({ error: 'Enter the invitation code.', field: 'code' }, 400);
    const address = [`code:${clientIp(c)}`];
    if (this.limiter.blocked(address)) return c.json({ error: 'Too many wrong invitation codes. Try again in 15 minutes.' }, 429);
    if (same(code, plain(this.code))) return null;
    this.limiter.fail(address);
    return c.json({ error: 'This is not the invitation code of this server.', field: 'code' }, 400);
  }

  private mark(state: string): string {
    return createHmac('sha256', this.key).update(state).digest('base64url');
  }

  /** What the cookie of a GitHub sign-in keeps when the code was given: its state, and the mark on it. */
  marked(state: string): string {
    return `${state}.${this.mark(state)}`;
  }

  /** The state in the cookie of a GitHub sign-in, and whether that sign-in may make a new account. */
  read(cookie = ''): { state: string; invited: boolean } {
    const [state = '', mark = ''] = cookie.split('.');
    return { state, invited: !this.needed || same(mark, this.mark(state)) };
  }
}
