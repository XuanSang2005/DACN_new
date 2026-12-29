# ADR 0016: Shared rules, actors and actions in quality requirements

Status: Accepted · Date: 2026-12-27, decision 3 widened the same day · Amends ADR 0001 (criterion T2a) and ADR 0005 (mode)

## Context

Three texts of `src/contracts/glossary.ts` left a case open. Measured on 27 runs of 2026-12-27 (three cases, three models, three runs each):

- **Mode.** On `mama-crm`, the dependencies on the component that keeps one organisation's data from another's are all `sync` in 5 runs, all `unknown` in 2 and mixed in 1. All 86 dependencies step 7 had added were `unknown`, because its answer schema has no room for a mode (ADR 0005).
- **Who is acting.** 4 of 9 `biking2` runs end with a component such as "Write Access" or "User Identification". Step 5 raised that no responsibility establishes who is acting, and step 7 answered with a new component, although no requirement describes sign-in, accounts or identities.
- **An action inside a quality requirement.** NFR-PERF-001 of `mama-crm` asks to import and process 250,000 scanned documents within 24 hours. All 9 runs map it `system_wide`, so nothing is reported, and in the 3 runs of Claude Opus 5.5 no component processes scanned documents.
- **An interface, and the target itself** (second review, 10 runs per case). NFR-INT-001 of `biking2` asks for an API for clients: in 7 final models no responsibility offers one, unreported. The reverse: NFR-SEC-002 of `mama-crm` is `partial` in 5 runs only for its "at most 90 minutes", and NFR-USA-001 of `biking2` in 3 only for how easy an entry is, which step 7 then added as an `explicit` responsibility.

## Decision

1. **A shared rule shows the wait.** A dependency for a rule that decides whether an operation may reveal or change data (ownership, permission, separation between organisations) is `sync`: the operation may not finish before the rule allows it. A dependency for a policy on what is done later, such as deleting data after a period, stays `unknown` unless the input shows the wait. Step 5 also judges the mode of the dependencies the last pass of step 7 added, in one small call (`modes`) that never stops the run.
2. **Who is acting is taken as given (T2a).** Recognising the person or system that acts is not a component, a responsibility or a gap, unless a requirement or an answer of the Solution Architect describes sign-in, accounts or identities. Saying who may act does not describe identities. A shared rule that rests on more, such as which data belongs to which owner, still gets a component of its own (T2).
3. **A quality target is never what is uncovered; an action or an interface named besides it is** (`COVERAGE_RULE`, in both mapping calls: step 4 and the remap of step 7). This holds for any requirement, not only a system-wide one, and also for a constraint on where or how the system runs. With everything else stated, the requirement is `covered`, or `system_wide` as defined. When no responsibility states the business action it names, or the interface the system must offer to other systems, it is `not_covered` or `partial`, and `uncovered` names that. Step 2 gives such an action an operation, in the call that may cite its requirement, and step 3 states the action and the interface as responsibilities, without the target. The definition of system-wide is unchanged: a first version put the rule there, which moved a requirement on one component (NFR-SEC-002) to `system_wide` in 3 of 5 checks and gave step 6 mapping words its answer does not have.

## Consequences

- Components that share such a rule form one group of synchronous dependencies, so stage 4.5 can only offer one quantum for them (ADR 0008).
- Checked on stored inputs with Claude Sonnet 5.6, before decision 3 was widened: the missing action is reported in the models that lack it (3 of 3 with the first wording, 1 of 1 with the final one) and not in those that have it (0 of 2, 0 of 1); on 2 `biking2` models no concern about identity is left, while missing rules on who may act are still raised; of 10 dependencies step 7 had added, the 5 on data separation became `sync` and the 3 on deletion stayed `unknown`.
- The gold of `clinic` was written before decision 2: one responsibility of its access-control component (C2.R3) identifies the requester, which is now taken as given.
- The widened decision 3, on one run per case with Claude Sonnet 5.6 (2026-12-29): every internal component of `biking2` offers its functions through an API; on `mama-crm` step 4 reported that nothing processes the scanned documents and step 7 added it; no requirement is left `partial` for its target. The prompts of steps 2 to 7 change, so cached answers of those steps do not replay.
