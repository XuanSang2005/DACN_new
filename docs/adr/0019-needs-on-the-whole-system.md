# ADR 0019: A need on the whole system counts for every component

Status: Accepted · Date: 2026-12-27 · Amends ADR 0006 (points 2 and 4) and ADR 0008 (points 1, 5 and 7)

## Context

Stage 4.5 separates components whose characteristics differ (ADR 0008), and a characteristic reached a component only through its operations. A review of the 30 runs of 2026-12-27 (three cases, ten runs each) found needs that got lost on the way, and options that were not what they said:

- **Needs on no component.** Step 6 names no operation for a need on the system as a whole. Stage 4.5 read that as "nowhere": 15 of 30 rounds, every `biking2` round.
- **Components without a need.** A component that holds no operation, such as the one that keeps one organisation's data from another's, got no characteristic, although step 4 maps a security requirement to it.
- **Two qualities without a name.** Step 6 could not say testability or simplicity, which the book table of 4.6 rates. Testing without external services was `other` in 5 of 10 `biking2` runs, so its label was deferred.
- **Two needs counted as two characteristics.** Spread and mix compared whole labels ("Security · CH1"), so two needs on Security were a mix: 25 of 29 warnings on a mix had a wrong number, and one leader had a third quantum for it.
- **Options ranked without the tax** on dependencies of unknown mode. In 5 rounds an option was worse than another partition with as many quanta, once the default one. Options also carried the LLM's argument for groups that code had picked.

## Decision

1. **A need on the whole system is suggested on every internal component** (an architectural need only, as before). The label says why, and the reviewer takes it off where it does not count. Through the reviewed labels it also counts for every quantum in 4.6.
2. **A component that holds no operation takes the needs whose non-functional requirement or constraint step 4 maps to it**, with a note on the label. A functional requirement gives none.
3. **Step 6 gets `testability` and `simplicity`**, both Maintainability in ISO/IEC 25010. Simplicity is about the design, not about ease of use.
4. **Spread and mix compare the characteristic**, the part of a label before " · ", as the characteristic sets do. Quantum Studio compares whole labels; no parity fixture holds two labels of one characteristic, so parity holds.
5. **A count option is the best partition of its count under the ranking of the leader** (acceptable first, score plus tax). It carries no text of the LLM, which proposes the number while code picks the groups; the count prompt says so.
6. **The ranking of the characteristics** takes priority, sources and components from the records that affect structure, when a quality has any.

## Consequences

- Replayed offline on the final round of the 30 runs with their stored answers, the leader changes in 2, both `biking2`, from 3 quanta to 2: `cmp-opus55-biking2-r2` (by 1 or by 4 alone) and `cmp-sonnet56-biking2-r3` (by 1). The default option is now the leader in all 30, and no option has a better partition of its count. Reading the testing need as Maintainability changes no leader.
- A component without a characteristic could join any quantum; one that now has a set may ask for its own. The sets to satisfy went up in 2 rounds and down in 4. More labels decide the count (ADR 0017).
- On one run per case with Claude Sonnet 5.6 (2026-12-29) step 6 used `testability` for four needs of `biking2` and `simplicity` for one; on `mama-crm` it also called two limits of scope `simplicity`, without effect because that need is not architectural. The number of quanta the LLM proposed first was the one the guard keeps, in all three. Cached answers of step 6 and of 4.5 do not replay.
- Rounds recorded earlier keep their labels, costs and options. Groups given by hand in 4.6 read step 6 directly, without decision 2.
