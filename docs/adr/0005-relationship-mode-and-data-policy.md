# ADR 0005: Interaction mode on relationships and store policy on data

Status: Accepted · Date: 2026-12-03

## Context

The style stage (4.6, `src/steps/12-style/`) reads a quantum profile: quanta with their characteristics, the edges between quanta with a mode (`SYNC`, `ASYNC`, `UNKNOWN`) and the data stores with a policy (`KEEP_SHARED`, `SPLITTABLE`, `UNKNOWN`). Its three structure signals (share of asynchronous edges, share of shared stores, share of atomic crossings) come from those two fields. Stage 4.5 returns only the quantum groups (component ids), and the component model of report Table 4.3 says neither whether a dependency waits for an answer nor whether data must stay in one place. Without them every structure signal is the neutral 0.5.

Three places could supply the fields: the architect at 4.6, Quantum Studio at 4.5, or the 4.3 pipeline. The project author chose the pipeline (2026-12-03), so that a run carries the facts the requirements already state and the architect reviews them instead of entering them.

## Decision

1. **Relationship mode.** `Relationship` (`src/contracts/model.ts`) gains `mode`: `sync` when the dependent side needs the other side's answer before its operation can finish, `async` when it hands work or a notice over and goes on, `unknown` when the input does not show it. Step 5 proposes it with each relationship. A relationship step 7 adds gets `unknown`: with one enum more in the patch schema, Claude refused the call ("compiled grammar is too large", live run 2026-12-03). Render shows a known mode in the table of the component diagram, and `async` on the line too (until 2026-12-28 every mode was on its line; ADR 0020).
2. **Data policy.** `DataRecord` (`src/contracts/workflows.ts`) gains `policy` and `policyReason`: `keep_shared` when a business rule needs every operation on the data to act on one consistent, current version (for example, at most one confirmed booking per slot), `splittable` when no rule needs that, `unknown` when the input does not show it, or when only an assumed answer calls for one current version (since 2026-12-27; `policyReason` then names that answer). Step 2 gets one more call, after the operations and workflows calls, that judges each data item once (`2-workflows/data-policy/`). A failed call does not stop the run: every item becomes `unknown` with a finding.
3. **Both are judgements from the requirements**, never technology choices: the prompts name no protocol, broker, database or transaction, and choose `unknown` when the text does not say. A record the LLM leaves out or labels with an unknown value becomes `unknown` with a finding.
4. **Stored runs** made before this ADR read a missing field as `unknown` (`policyReason` null), so they still open, render and go to 4.4 and 4.5.

## Consequences

- Report Table 4.3 and section 4.3 must list the two fields; until then this ADR is the record of the deviation.
- Step 2 makes one more LLM call per run when the input names data.
- Requirements rarely say whether a caller waits, so many relationships will be `unknown`; 4.6 treats `UNKNOWN` edges and stores as no observation, as before.
- The adapter from a run and its 4.5 selection to the 4.6 profile (`src/pipeline/style-profile.ts`, `pnpm style --run`) maps `sync`/`async`/`unknown` and `keep_shared`/`splittable`/`unknown` one to one, and a data item to the quanta whose components hold an operation that reads or writes it.
- Update 2026-12-27 (ADR 0016): the mode of a relationship step 7 adds is judged by step 5 on the recheck that follows the pass, so it is `unknown` only when the input does not show it or that call failed.
- Update 2026-12-06 (ADR 0009): 4.6 no longer computes the structure signals or a structural fit; mode and policy now feed stage 4.5 and the 4.6 structure flags only.
