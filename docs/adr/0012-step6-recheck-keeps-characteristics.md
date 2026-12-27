# ADR 0012: Step 6 recheck keeps the characteristics and asks for proposals only when an operation moved

Status: Accepted · Date: 2026-12-07

## Context

The refine loop (`pipeline/refine.ts`) runs steps 5–6 on revision 0 and again on every revision step 7 produces, so step 6 made both of its calls up to three times per run. In the three evaluation runs of 2026-12-05 (`eval-*-2026-12-05`), steps 5–6 used 63 % of the tokens of steps 2–7. The `characteristics` call alone took 14 % of the tokens and was the slowest call (421 s over 9 calls). `proposals` took 11 % and returned no proposal in 8 of its 9 calls.

The `characteristics` call judges requirements and operations. Step 7 moves operations between components but never changes them, and code already derives the components of each characteristic. Even so, asking again on the same input changed the answer (biking2: 21, 20, then 15 characteristics). That changed the issues step 7 saw and the characteristics stage 4.5 read. In all six rechecks of those runs, step 7 moved no operation.

A first idea was to skip `proposals` when no component holds operations with differing characteristic sets. It would have skipped none of the 9 calls: every revision had such a component.

## Decision

1. On a recheck, `analyseCharacteristics` receives the step 6 run on the previous revision (`options.previous`: the components it saw, its output, and the ids of its proposals that step 7 left open). It does not call `characteristics` again. It keeps the records with their ids and derives `componentIds` again from the current components. `STEP6-REQUIREMENT-NOT-ANALYSED` is reported again from the kept records.
2. `proposals` is asked again only when some component holds other operations than in the previous revision (`sameHolding`). A component added with no operations does not count. When nothing moved, the step keeps the previous proposals that step 7 left open and whose components still exist. A proposal that step 7 applied, declined or asked the Solution Architect about is not kept.
3. A rerun after clarification starts a new refine loop, so revision 0 of that loop asks both calls again with the new answers.

Report 4.3.5 says the loop returns to steps 5–6 "to recheck affected interactions, scenarios, quality effects, and trade-offs". This decision reads "affected" as operations that moved. Quality needs do not depend on component boundaries.

## Consequences

- When no operation moves, a recheck of step 6 makes no LLM call. Its `input.json` records `previous`, and `output.json` has `calls: 0`. There is no `characteristics/` or `proposals/` call directory, as already happens when there is nothing to propose.
- Characteristic ids stay the same across revisions, so stage 4.5 and step 7 see one stable set per run.
- The proposals call no longer sees relationships that step 7 added or dropped unless an operation also moved. A new dependency alone does not trigger new boundary proposals.
- The README evaluation of 2026-12-05 was measured before this change.
