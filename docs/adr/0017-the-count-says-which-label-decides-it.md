# ADR 0017: The count says which label decides it

Status: Accepted · Date: 2026-12-27 · Extends ADR 0008

## Context

On `biking2` the number of quanta changed between runs of the same model: 2, 3, 1 with Claude Opus 5.5 and 1, 2, 3 with Claude Sonnet 5.6. Its components hardly depend on each other, so the split follows the characteristic sets (ADR 0008), and step 6 does not place the same characteristics on the same components in every run. In `cmp-sonnet56-biking2-r2` all four components carry Security and only Location Tracking also carries Performance efficiency: two quanta, one without that label. The reviewer saw a leader ranked over every partition and nothing that said it stood on one label.

## Decision

1. **The rule stays.** Differing characteristic sets need separate quanta. No voting, no repeated runs, no smoothing: results may vary between runs and the reviewer decides. What was missing is what a count rests on.
2. **Code checks each label when the round is recorded** (`labelSensitivity` in `solver.ts`): it takes one characteristic off one component, works out the leader's count again, and keeps the labels that change it. They are stored in the round's `options.json`, reported as `STEP11-COUNT-RESTS-ON-LABEL` (warning), and shown where the reviewer picks the partition: "Without Performance efficiency on Location Tracking, the leading partition has 1 quantum instead of 2."
3. **Exact or absent.** The answer is the one the revised ranking would give. Ranking again for each of 39 labels took 4.8 s with 12 components in 8 SYNC clusters. Each part of the ranking key is a sum over the quanta, so rating the 255 possible quanta is enough (0.26 s, same counts). There is no value where the leader itself is only the best found: above 8 components with more than 8 SYNC clusters, or with no acceptable partition.
4. **The value belongs to the recorded round** and is never computed again. An LLM partition that joins later cannot make it wrong: where a value exists every partition that can lead was already ranked.

## Consequences

- Of the 18 `biking2` and `mama-crm` rounds compared on 2026-12-27, five have such a label, all on `biking2` (7, 2, 8, 1 and 3 labels). Every `mama-crm` round stays at one quantum without any single label. Recording a round took at most 14 ms longer.
- It covers taking one label away. It does not say what one more label would do, or two fewer, or another mode of a dependency, so "no single label changes the count" does not make the count certain.
- When all components carry the same set, every label counts: in `cmp-opus55-biking2-r3` one quantum becomes two without any one of its eight. The screen shows three and folds the rest.
- Rounds recorded earlier have no value and show nothing.
- Ranking, count, guard, acceptability and ids are unchanged, and so is the parity with Studio.
- Update 2026-12-27 (ADR 0019): a need on the whole system is now a label on every component, so more labels decide the count. Replayed, the five rounds above have 10, 8, 12, 10 and 7 of them. The answer still equals ranking again without the label, for all 404 labels of the 30 rounds of that day.
