import { integer } from '../llm/config.js';
import type { ModelUse, NewModelUse, UserStore } from '../store/user-store.js';
import type { JobPhase } from './jobs.js';

// How many runs a user, and the whole server, may take from the model in 24 hours
// (docs/adr/0022-invitation-code-and-daily-limits.md). Whatever asks the model for something is recorded before it starts
// and either counts as one more run or is covered by one that did: a run counts when it is started, and for 24 hours that
// covers one build and LATER_CALLS calls of the later stages. What goes beyond counts again, and covers as much again.

/** Runs in 24 hours; Infinity: no limit. */
export interface Limits { perUser: number; total: number }
export const NO_LIMITS: Limits = { perUser: Infinity, total: Infinity };

/** MAX_RUNS_PER_DAY and MAX_RUNS_PER_DAY_TOTAL. Throws, naming the variable, for a value that is not a whole number of at least 1. */
export const limitsFromEnv = (env: NodeJS.ProcessEnv = process.env): Limits => ({
  perUser: integer(env, 'MAX_RUNS_PER_DAY', Infinity, 1),
  total: integer(env, 'MAX_RUNS_PER_DAY_TOTAL', Infinity, 1),
});

/** The phase of a job, or `call`: a model call of stage 4.4, 4.5 or 4.8. */
export type UseKind = JobPhase | 'call';
export interface Use {
  caseName: string;
  runId: string;
  kind: UseKind;
  /** For `call`: how many calls it may make; 1 by default. */
  calls?: number | undefined;
}

/**
 * The calls after its build that a counted run covers. A run makes 15 to 33 itself (llm/config.ts); the later stages need 7 with
 * a review of three rounds, and 18 with a revision and its review, a second round in 4.5 and the facts of 4.8 twice.
 */
const LATER_CALLS = 20;
/** A revision from a comment is a pass of step 7 with its recheck, which makes 3 to 6 calls (llm/config.ts). */
const REVISION_CALLS = 5;
const DAY = 24 * 60 * 60 * 1000;

/** Whether the run was counted within the last 24 hours (`uses` goes back no further) and has room for `use` since. */
function isCovered(uses: ModelUse[], use: Omit<NewModelUse, 'counted'>): boolean {
  if (use.kind === 'clarify') return false; // a start is a run of its own, whatever its name
  const run = uses.filter((u) => u.caseName === use.caseName && u.runId === use.runId);
  const last = run.map((u) => u.counted).lastIndexOf(true);
  if (last === -1) return false;
  const since = run.slice(last);
  if (use.kind === 'build') return !since.some((u) => u.kind === 'build');
  return since.reduce((n, u) => n + u.calls, use.calls) <= LATER_CALLS;
}

/** When one more run fits under the limit: once enough of the counted ones are a day old. null when it does now. */
const fitsAt = (counted: ModelUse[], limit: number): number | null =>
  counted.length < limit ? null : counted[counted.length - limit]!.at.getTime() + DAY;

/** A time to wait, rounded up to the minute: `3 h 20 min`. */
export function waitText(ms: number): string {
  const total = Math.max(1, Math.ceil(ms / 60_000));
  const [hours, minutes] = [Math.floor(total / 60), total % 60];
  return [hours > 0 ? `${hours} h` : '', minutes > 0 ? `${minutes} min` : ''].filter(Boolean).join(' ');
}

/** Recorded, and to be given back when the model was not asked after all (never throws); or why it was refused. */
export type Taken = { refused: null; giveBack: () => Promise<void> } | { refused: string };

/** What is left of the limit that is nearer: the user's own, or the one of the whole server. */
export interface RunsLeft {
  of: 'user' | 'server';
  limit: number;
  left: number;
  /** When the next run can start; null when it can now. */
  nextAt: string | null;
}

export class RunQuota {
  constructor(private readonly users: UserStore, private readonly limits: Limits, private readonly now: () => Date) {}

  /** Without a limit nothing is recorded: the server works as it did before there were any. */
  private get limited(): boolean {
    return this.limits.perUser !== Infinity || this.limits.total !== Infinity;
  }

  /** Records that the user is about to ask the model for something, or says why not and when it is possible. */
  async take(userId: string, { caseName, runId, kind, calls = 1 }: Use): Promise<Taken> {
    if (!this.limited) return { refused: null, giveBack: async () => undefined };
    const at = this.now();
    const use = { userId, caseName, runId, kind, calls: kind === 'call' ? calls : kind === 'revise' ? REVISION_CALLS : 0, at };
    let refused = '';
    const recorded = await this.users.recordUse(new Date(at.getTime() - DAY), (uses) => {
      if (isCovered(uses, use)) return { ...use, counted: false };
      refused = this.refusal(uses, use);
      return refused === '' ? { ...use, counted: true } : null;
    });
    if (recorded === null) return { refused };
    const giveBack = () => this.users.removeUse(recorded.id)
      .catch((error: Error) => console.error(`${kind} of ${caseName}/${runId} never reached the model and still counts: ${error.message}`));
    return { refused: null, giveBack };
  }

  /** What the user has left today; null on a server without a limit. */
  async left(userId: string): Promise<RunsLeft | null> {
    if (!this.limited) return null;
    const { user, server, nextAt } = this.standing(await this.users.usesAfter(new Date(this.now().getTime() - DAY)), userId);
    const rest = { nextAt: nextAt === null ? null : new Date(nextAt).toISOString() };
    return server < user ? { of: 'server', limit: this.limits.total, left: server, ...rest } : { of: 'user', limit: this.limits.perUser, left: user, ...rest };
  }

  /** What is left of the user's limit and of the server's, and when one more run fits under both (null: now). */
  private standing(uses: ModelUse[], userId: string): { user: number; server: number; nextAt: number | null } {
    const all = uses.filter((u) => u.counted);
    const own = all.filter((u) => u.userId === userId);
    const waits = [fitsAt(own, this.limits.perUser), fitsAt(all, this.limits.total)].filter((time) => time !== null);
    return {
      user: Math.max(0, this.limits.perUser - own.length),
      server: Math.max(0, this.limits.total - all.length),
      nextAt: waits.length === 0 ? null : Math.max(...waits),
    };
  }

  /** Why one more run does not fit; '' when it does. */
  private refusal(uses: ModelUse[], { userId, kind, at }: Omit<NewModelUse, 'counted'>): string {
    const { user, nextAt } = this.standing(uses, userId);
    if (nextAt === null) return '';
    const runs = (limit: number) => `limit of ${limit} run${limit === 1 ? '' : 's'} in 24 hours`;
    const reached = user === 0 ? `you have reached your ${runs(this.limits.perUser)}` : `this server has reached its ${runs(this.limits.total)}`;
    const wait = waitText(nextAt - at.getTime());
    return kind === 'clarify'
      ? `${reached[0]!.toUpperCase()}${reached.slice(1)}. The next one is possible in ${wait}.`
      : `This would count as one more run, and ${reached}. It is possible in ${wait}.`;
  }
}
