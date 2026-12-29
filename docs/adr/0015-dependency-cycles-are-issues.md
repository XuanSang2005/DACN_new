# ADR 0015: A dependency cycle is an issue step 7 must answer, and the loop has three passes

Status: Accepted · Date: 2026-12-27

## Context

Step 5 reports a dependency cycle between internal components as a finding (`STEP5-DEPENDENCY-CYCLE`). Step 7 never saw it: it took its issues only from the concerns, the scenarios, the split proposals and the mapping. From the 27 runs of 2026-12-27 (three cases, three models, three runs each):

- 5 of the 9 `mama-crm` runs end with cycles of 4 to 9 components. `cmp-opus55-mama-crm-r3` stopped as `no_issues` with 9 of its 11 internal components in one;
- no run lost its cycle, and in 4 of the 5 the dependencies step 7 added pulled more components in;
- 14 of the 27 runs stopped at the limit of two passes. On `mama-crm` the mean number of issues went 22 → 13 → 5, which was read as a loop still converging.

Report 4.3.5 lets step 7 change dependencies and asks only for "a configured repair limit". A cycle is not always an error: two components can each need something of the other.

## Decision

1. **A cycle is an issue** (source `cycle`, ids `CY1`, `CY2`, …), one per group of components that all reach each other, without external systems. Code finds it in the model and writes its text (`cycleIssues` in step 7): the members by name, then every dependency between them. The answer schema stays as it is, because the provider refuses a larger one (`PATCH_LISTS`).
2. **A needed cycle is declined with a reason, not forced apart.** The prompt asks step 7 to look at each listed dependency: drop it when no responsibility needs it, or move what makes one direction necessary. When every one is needed, step 7 declines and says which need runs in each direction.
3. **Settled by members.** A cycle that a pass declined or asked about is not raised again while its members are the same; its id is not compared, because ids are renumbered. A cycle with other members is a new issue. One that a change claimed to answer but that is still there comes back. A merge that code refuses (ADR 0013) does not settle a cycle.
4. **`no_issues` means none is left.** A loop whose only remaining issues were settled by an earlier pass stops as `settled`.
5. **Three passes instead of two** (`MAX_PASSES`). This alone did not help: the loop was not converging by itself. On the first run with three passes the third took 8 issues to 7, because every recheck found other gaps. ADR 0018 corrects that.

## Consequences

- Step 7 gets more issues per pass, and the text of a large cycle is long: 9 components with 28 dependencies take about 4,000 characters.
- A pass makes 3 calls, one more when a scenario has to be walked again (ADR 0018), when it adds a dependency (step 5 then judges its mode, ADR 0005) and when it moves an operation. `LLM_MAX_CALLS` stays 40: three passes make at most 33 on `mama-crm`.
- A cycle left at the limit is an open issue the reviewer sees in words, with its members (`pipeline/open-issues.ts`). Runs stored before this change keep the open issues they recorded.
- The step 7 prompt changed, so cached answers of that step do not replay. On the `mama-crm` run of 2026-12-29 (Claude Sonnet 5.6) one cycle of 3 components is left, declined with the need in each direction. The three Sonnet runs of 2026-12-27 ended with a cycle of 7, two of 4, and none.
