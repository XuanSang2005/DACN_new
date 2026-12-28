# ADR 0009: Style selection takes its weights from the 4.5 hand-off and has no structural fit

Status: Accepted · Date: 2026-12-06

## Context

The style stage (4.6, `src/steps/12-style/`) followed the style report v0.13. Its S0 form asked for H/M/L ratings of the system's and each quantum's characteristics and turned them into weights with ROC (Barron & Barrett 1996). Its L1 score mixed in a structural fit: U_L1 = (1 − η)·U_char + η·SF, η = 0.2, where SF scored each style against three signals of the edges, stores and must-links between quanta.

Report 4.5 (Figure 4.5, steps 6–7, Gate B) already ends with S_q, must-have flags and reviewed weights w_q,c per quantum in the hand-off, and stage 4.5 chooses the quantum boundaries from the same edges, stores and must-links. The project author decided (2026-12-06) that 4.6 takes the weights from the hand-off instead of deriving them, and drops the structural fit, which counted that structure a second time.

## Decision

1. **Weights.** A characteristic of a quantum must carry `weight` (w_q,c); `importance` and the ROC and equal-weight fallbacks are removed, with the rules `STEP12-ALL-HIGH` and `STEP12-WEIGHTS-EQUAL`. Weights that do not sum to 1 are rescaled with `STEP12-WEIGHTS-NOT-NORMALISED`.
2. **System weights.** The hand-off has none, so S2 and L1 use the mean of the quanta's weights, each quantum counting the same; a must-have of any quantum is a must-have of the system. The input has no system `characteristics` any more.
3. **No structural fit.** U_L1 = U_char. E7 (η), E8 (`structural_fit_directions.csv`) and E9 are removed, and the sensitivity sweep runs over (π, μ) only. Edges, stores and must-links still raise the structure flags (`SYNC_UNDER_EDA`, `L2_STYLE_UNSUPPORTED_BY_STRUCTURE`, `EVENTUAL_ON_ATOMIC`).
4. **Placeholder.** Stage 4.5 in this repo has no step 7 yet, so `src/pipeline/style-profile.ts` gives each quantum's characteristics equal weights 1/|S_q| and says so in its notes (the author's choice over a must/should/could ratio).
5. **Characteristics as reviewed in 4.5** (2026-12-27). S_q is the set of qualities of the labels the confirmed 4.5 round applies, on the components the reviewer left them on; step 6 is not read a second time, so a label deferred, widened or narrowed in 4.5 counts that way here. A deferred label, and one whose quality step 6 could not name (`other`), count for no quantum and are named in the notes. Quanta grouped by hand have no reviewed labels: they take the architectural needs of step 6, one on the whole system for every quantum.

## Consequences

- The report's 4.6 chapter must drop S0 and SF and describe the derived system weights; until then this ADR records the deviation.
- The worked example changes: event_driven 0.556 > service_based 0.548 > microservices 0.515 > space_based 0.514; bundles event_driven 0.601, microservices 0.581, service_based 0.572; the bundle order holds in 6 of 9 sweep settings.
- The parity fixture and the worked-example gold are regenerated with the unchanged Python engine at η = 0 and the derived system weights (`parity_oracle.py`); 60/60 profiles agree.
- Equal weights carry no information about which characteristic matters more until 4.5 writes reviewed weights.
- Open, for the author (not changed): the weights are equal over the qualities of step 6, not over the ISO/IEC 25010 characteristics 4.5 works with, so a characteristic split into several qualities takes a larger share, rated or not. Security stands for security, privacy, data integrity and auditability; sources rate only the first, for three styles, and on `mama-crm` they hold 3–4 of the 6–8 shares. With one share per ISO characteristic the first style of those ten runs would lead by 0.014–0.064 instead of 0.009–0.032, and none would be a near tie, as 8 are now (stored runs replayed on 2026-12-27).
