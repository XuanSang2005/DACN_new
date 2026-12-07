# ADR 0011: Style combinations per level in stage 4.6

Status: Proposed · Date: 2026-12-06

## Context

Stage 4.6 picks one style for the system (L1) and one per quantum (L2). The project author asked (2026-12-06, item 6)
that each level pick the styles that are used together (e.g. microservices + event-driven), that the search loop from
the outer distributed styles down to atomic ones and stop there, that only 2–3 styles be mixed, and that lower levels
stay compatible with upper ones. Hybrid styles are the norm in practice (Harrison & Avgeriou 2008), while mismatches
between composed styles come from their features (Garlan, Allen & Ockerbloom 1995; Abd-Allah 1996). The intra- and
inter-level fit formula and the compatibility table are being rebuilt in parallel (items 5 and 7), and S0 and the
structural fit are being removed (items 1 and 2).

## Options considered

- **A. Replace L1/L2 by combinations now.** One model, but it rewrites `rank.ts` and `step.ts` while the S0/SF removal
  changes the same code, and the review cards and decision assume one L1 style.
- **B. Add a combination search next to the bundles (chosen).** New `combine.ts`, a `combinations` field on the
  recommendation; the bundles, review cards and decision are untouched. Costs a second view of the result for a while.
- **C. Score combinations as new "styles" in the datasets.** Needs ratings for every pair, which no source gives.

## Decision

1. A combination is 1 to K_max = 3 styles of **one tier** (distributed or atomic, from `style_features.csv`
   `distribution`). Level 1 = system, 2 = quantum, 3 = inside one deployment unit. A distributed combination descends
   one level; an atomic one stops; the deepest level (D_max = 3) takes atomic styles only. With more than one quantum,
   level 1 is distributed; microservices only appear at level 1; S1.2 exclusions and S2 vetoes hold at every level.
2. Every admissible subset is scored (129 at most per scope); the top 3 at level 1 start plans, the best is taken per
   scope below. Final = Fit − π_β(1 − Cohesion) − π_β(1 − Cross) − ρ(|S| − 1), with Fit = Σ w·max over members,
   Cohesion = min pair A, Cross = min C(upper, lower) (`docs/style-selection-formulas.md` §12). This formula is a
   design choice with no validating study yet. The member aggregation is an OWA with orness α (E24; 1 = max), to be
   calibrated on documented systems (formulas §12).
3. The formula pieces sit behind `CombinationScorer`; A reads `04_compatibility/style_pair_affinity.csv` (columns
   `style_a, style_b, value, sources, status`, symmetric), agreed with the compatibility thread. Until it exists, A is
   min(C(a,b), C(b,a)) of the v3 nesting table, with `STEP12-AFFINITY-PLACEHOLDER`.

## Consequences

- Under the v3 table, microservices × event-driven has A = 0.5, so mixed level-1 combinations rank below single
  styles on the worked example; this is a data limit, not a search limit, and changes with the new table.
- Greedy choice below level 1 can miss a plan whose quantum combinations only pay off together; a beam is the fix if
  a later evaluation shows it.
- Still open: review cards and the decision per combination plan, the UI, and retiring the single-style bundles once
  the formula and table are settled.
