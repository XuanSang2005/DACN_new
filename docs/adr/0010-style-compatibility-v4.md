# ADR 0010: Style compatibility v4, across levels and at one level

Status: Accepted · Date: 2026-12-06

## Context

The v3 table `style_compatibility.csv` gave C(L1, L2) for a style inside a quantum, from Abd-Allah's (1996) Table 8
mismatches with a penalty per family. The project author found many cells wrong, and stage 4.6 now combines 2–3
styles per level, nested from distributed styles down to a monolithic one. Three faults explain most v3 errors:
event-based was given no shared data variables, against Abd-Allah's Table 6; #9/#12 (an event into a unit that takes
no events) cost 0.25 while #15 (a remote call into a single-node unit) cost 0, though one boundary adapter resolves
both; D1 depended on a flag, so service_based × service_based was 0.5 and event_driven × event_driven 1. The table
was also edited as data, with no way to rebuild it.

## Decision

1. Two relations, after Garlan & Shaw (1994, s.3.8): **C(U, L)**, directed, for L nested inside a unit of U
   (`style_compatibility.csv`, same columns as v3); **A(s, t)**, symmetric, for s and t at one level
   (`style_pair_affinity.csv`). A checks Table 8 in both directions, since Abd-Allah's group operation joins peers.
2. Each check has an ordinal **grade** (`mismatch_decisions.csv`, one column per relation, each with its reason);
   a cell takes the worst grade, and two distinct `risky` families give `should_not`. Grade values are E19's
   (1.0 / 0.7 / 0.45 / 0.1), the values of the review card answers, so c_min = 0.4 removes only `should_not`.
   No published model turns mismatches into numbers (Yakimovich, Bieman & Basili 1999 give ordinal distances only).
3. The tables are built by `pnpm compat:build` (`eval/compat-build.ts`); a test fails when a committed table differs
   from its inputs. Published statements that two styles are used together sit in `co_use_evidence.csv` as a
   separate column of A; they do not change its value.

## Consequences

- C changed by judgement in 18 directed cells; 10 more moved only because grade values replace the v3 penalties, and 5 rows are new (`compatibility_v3_vs_v4.csv`). L2 under a distributed L1 now prefers monolithic
  internals; a distributed partner belongs at the same level (A), which the combination search uses.
- The worked example and the parity fixture were computed on v3 and keep it (`parity/style_compatibility_v3.csv`)
  until the Python engine is rerun; they check the math, not the table.
- Event-driven and pipeline follow Richards & Ford on distribution, not Table 6 (`deviation_from_table6`), as the
  project author decided on 2026-12-06. Open, from an in-project AI review (not an outside review): A has no check on top-level partitioning, so
  A(layered, modular_monolith) = 1; A(microservices, orchestration_soa) = 0.45 may deserve `should_not`.
- Grades and the escalation rule are design choices, not validated by an outside expert. Gacek (1998) extends
  Abd-Allah's features and mismatches; it was not read and is the next source to check the table against.
