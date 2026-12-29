# ADR 0021: One quantum ranks the monolithic styles, and thin evidence recommends none

Status: Accepted · Date: 2026-12-29 · Amends ADR 0009 (which styles are ranked) and ADR 0014 (point 1, when going on without a style is offered)

## Context

Stage 4.6 recommended what its evidence did not carry. From the 30 runs of 2026-12-27 (three cases, ten runs each):

- **One quantum, a distributed style.** 25 runs have one quantum, and 15 of them ranked a distributed style first, all ten of `mama-crm` among them. With one quantum S1 kept every style, although the stage states the assumption that a quantum is one deployment unit. The real systems are single deployments: biking2 is one jar on one host (its arc42 deployment view), and every MaMa-CRM campaign must be able to run in a virtual machine of its own (CON-010). The approval goes on into 4.8, which gives a quantum with a distributed style a node of its own for that reason.
- **A recommendation without evidence.** For the style ranked first, a median of 67 % of the weight lay on characteristics nothing rates it on, where it scores the neutral 0.5. The result still said `RECOMMENDED`, and the evaluation script approved the first bundle in all 30 runs.

Leaving the distributed styles out is not enough by itself: with the sources of that day the first monolithic style scores 0.500 to 0.506 in those 25 runs, less than 0.01 ahead of the next in 22.

## Decision

1. **One quantum ranks the monolithic styles**: those that run on one node by `distribution` in `style_features.csv`. The combination plans (ADR 0011) take the same range. The other five stay in the result as not considered, with the reason. This is a default of the stage, not a rule of the book: its table also lets a distributed style have one quantum.
2. **The architect can bring the distributed styles back** with a written reason (`distributed: { reason }` in the profile and the request, `--distributed` in the CLI, a control on the screen). The result is then the one of before, and the reason is one of its assumptions. An approved constraint that the quantum is deployed as several units does the same. With several quanta the range is as before.
3. **`NOT_ENOUGH_EVIDENCE` is a state of its own.** It holds when sources rate the style ranked first, the system style of the first bundle, on less than half of the system weight (E25 `rated_min`; exactly half is enough). Only the style's own evidence counts: a quality rated for another style does not carry the recommendation. In a near tie the verdict still goes by the first. The result names the style, the share and what nothing rates it on (`evidence`, `STEP12-NOT-ENOUGH-EVIDENCE`) and keeps the ranking as information. A field beside `RECOMMENDED` would have left everything that reads only the state, such as the evaluation tables, with the wrong word.
4. **Going on without a style is then the main way on**, on the screen and for the evaluation script. A bundle can still be approved; none is picked beforehand, and the stage then says how much of the weight sources rate that style on.

## Consequences

- Computed again on the 30 stored runs, with the sources of 2026-12-27: no run with one quantum ranks a distributed style, and 21 runs are `NOT_ENOUGH_EVIDENCE` (17 of the 25 with one quantum, 4 of the 5 with several; 9 of the ten `mama-crm` runs). 9 stay `RECOMMENDED`; 7 of these are exactly at half and have no clear winner.
- With the 41 ratings added on 2026-12-29 (`02_model_A/`) no run is below half: sources rate the first style on a median 75 % of the weight, and no result is without a clear winner.
- Open: the three older security ratings (0 for layered, pipeline and SOA, `ALRAZGAN2025_T4`) come from a mark that can also mean "unsure" in the paper behind them. They are kept, because the parity fixture rests on them.
- To count a rating of any style in the range would flag only 9 runs, none of `mama-crm`: security is rated for layered and pipeline, not for microkernel, which ranks first there. `STEP12-UNKNOWN-CHARACTERISTIC` still speaks about the range: no source rates the quality for any style in it.
- 4.7 reads the decision and the bundle, not the state, so its input digest is as before. Results stored earlier are shown and decided as they are.
- A result with enough evidence has no new field, so with several quanta its hash and the decisions on it stand. With one quantum the result changes when it is computed again, and an earlier decision on it stops counting.
- Half is a design choice, not calibrated. New sources move a system over the limit without a change of code.
