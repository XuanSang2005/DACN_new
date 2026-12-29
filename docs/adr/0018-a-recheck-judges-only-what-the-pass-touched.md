# ADR 0018: A recheck of step 5 judges only what the last pass touched

Status: Accepted · Date: 2026-12-27

## Context

After every pass of step 7, step 5 walked through a new set of scenarios and wrote a new list of concerns. So every pass found other gaps, and the loop ended at its limit whatever the limit was:

- On the first run with three passes (`fix-sonnet56-mama-crm-r1`) the issues, without the dependency cycles, went 22 → 8 → 8 → 7. All 8 of the third pass were about situations no earlier pass had raised.
- In the stored runs of 2026-12-27, compared by the words they share, 61 % of the concerns and open scenarios of later rounds are new on `mama-crm` (109 of 180) and 84 % on `biking2` (38 of 45).

Report 4.3.5 says the loop "returns to steps 5–6 to recheck affected interactions, scenarios, quality effects, and trade-offs". ADR 0012 reads "affected" for step 6; this is the same decision for step 5.

## Decision

1. The analysis of revision 0 stays as it is. A recheck gets the step 5 output of the previous revision and the change log of the pass (`options.previous`). Scenarios and concerns keep their ids. A new concern continues the numbering, and no id is used twice.
2. **Scenarios.** Walked again are those a change claims to answer, and those a change may have broken: a component in them lost an operation or a responsibility or is gone, or a dependency in them was dropped. What only adds breaks none. The others are carried over. The call adds no scenario, and with nothing to walk it is not made.
3. **Concerns.** One call checks the concerns the changes claim to answer and returns those that still hold; one it does not return is resolved. It may raise a new concern only when a change caused it. The others are carried over.
4. **A decision holds until the record is judged again.** A concern or scenario that a pass declined or asked about is left out of the issues by its id. If step 5 has judged it again since and it is still open, it is raised again.
5. **A loop that blocks says what is open.** It used to report an empty list when step 5 or 6 failed.

## Consequences

- Fewer calls and tokens. The stored rechecks walked 22.7 scenarios each on `mama-crm` and 20.2 on `biking2`; under this rule they would walk 7.0 and 3.5. The scenario calls of the rechecks wrote about a fifth of the output tokens of steps 1–7.
- The exceptions found are those of revision 0. A gap that no scenario or concern of revision 0 shows is not found later.
- The reviewer still sees everything left open. The lists of a revision are complete, with the declined and asked records, so more loops end as `settled`.
- A change that fixes a carried record without naming it leaves the record as it was: it stays listed as open or declined.
- Only the prompt keeps a new concern to what a change caused; code cannot check it. On one `mama-crm` run with Claude Sonnet 5.6 (2026-12-29) it held for all three new concerns; the issues, without the cycles, went 19 → 4 → 3 → 0 and the loop ended as `settled`.
