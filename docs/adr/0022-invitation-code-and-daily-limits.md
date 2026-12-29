# ADR 0022: An invitation code and daily limits for a public server

Status: Accepted · Date: 2026-12-29 · Amends ADR 0004 (points 1, 4 and 5)

## Context

The app runs on a public address. Anyone can make an account there, by email or with GitHub, and every account starts runs with the LLM key of whoever runs the server. A run costs 0.6 to 4 US dollars at list price (README, Evaluation). Only `LLM_MAX_CALLS` per phase and one job at a time held that back; nothing limited how many runs one user, or all of them together, could start.

## Decision

1. **`SIGNUP_CODE`: a new account needs an invitation code.** On the sign-up form it is looked at before the other fields, so nobody without it learns which emails have an account. Accounts that exist sign in as before, both ways, and `pnpm user add` needs no code. `GET /api/auth/providers` says that a code is needed, not which. The demo sign-in would make an account without it, so it is off while a code is set. Empty: sign-up stays open.
2. **With GitHub the code comes first.** The sign-up page sends it by `POST /api/auth/github`. The right one starts the sign-in with a mark: the state cookie of ADR 0004 (httpOnly, 10 minutes) then holds the state and its HMAC, with a key made at each start of the server. The callback makes a new account only when the mark is there and fits the state; otherwise the browser goes to the sign-up page, which asks for the code. The code itself is in no address, cookie or log.
3. **Guesses.** Codes are compared by their hashes in constant time. Wrong ones count per address like failed sign-ins (50 in 15 minutes), but apart from them: who guesses codes does not block signing in.
4. **`MAX_RUNS_PER_DAY` per user and `MAX_RUNS_PER_DAY_TOTAL` for the whole server** (empty: no limit, and nothing is recorded). The rule: *a run counts when it is started, and for 24 hours that covers one build and 20 model calls of stages 4.4, 4.5 and 4.8 (a revision from a comment is five of them); what goes beyond, or is asked of a run on a later day, counts as one more run.* A review in 4.4 takes as many calls as the rounds asked for, every other step one. The later stages need 7; with a revision and its review, a second round in 4.5 and the facts of 4.8 twice, 18. So a limit of 5 is five runs from the input to the deployment diagram, and neither the later stages, nor revisions, nor building again get round it.
5. **Recorded before it starts**, in the table `model_uses` (who, which run, what, how many calls, whether it counted, when). The table is locked between the look and the record, so of two starts at one moment, also on two servers, the second sees the first. It is given back when the model was never asked: the job could not start, `run-case` ended before it recorded its phase, or a stage refused the call or found no key. What failed or was stopped later counts, because it may have cost money.
6. **Over a limit the answer is 429** and says when the next run is possible. `GET /api/quota` gives what is left of the nearer limit; the new-run screen shows it.

## Consequences

- The limits bound what is asked, not the bill: a counted run is one build and up to 20 more calls, whatever they cost. A run started late on one day may be built on the next, so a single day can have up to twice as many builds as the limit; over several days the limit holds.
- One code for everybody says who may join, not how often. An invited person can make several accounts, each with its own limit: `MAX_RUNS_PER_DAY_TOTAL` is what bounds the bill. A new code takes a restart; the accounts stay.
- Behind a proxy all browsers share one address (ADR 0004), so one person who guesses keeps everybody from signing up for up to 15 minutes. At 4,800 guesses a day a short code does not hold.
- A run that only replays saved answers counts too: whether they are saved is known once it has run. Runs from the command line are not counted.
