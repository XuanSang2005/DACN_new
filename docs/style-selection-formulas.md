# Architecture style selection: the formulas in plain words

This file explains each number that `pnpm style` prints: where it comes from, why it is computed that way, and how to
read it. The §5 example has four quanta (Catalog/Search, Order/Payment, Notification and Reporting/ETL).
The numerical gold uses the frozen v3 compatibility table and PC01–PC19. The CLI uses the live v4
table and PC01–PC35, so some values differ. Run the live example with:

```bash
pnpm style knowledge/style-selection/worked-example/quanta.json
```

The code is in `src/steps/12-style/`. The parameters (numbers such as 0.2, 0.125, 0.5) are in
`knowledge/style-selection/parameters.csv` (one value per row, read by the code), each with a code E1, E2, …;
`expert_parameters.csv` next to it describes them for people

---

## 0. The whole picture in one minute

Picture choosing **how to organise a company** with 4 departments.

- **L1 (system style)** is how the whole company is organised: do departments talk by email (event-driven), in
  meetings (service-based), or is each department an independent subsidiary (microservices)?
- **L2 (quantum style)** is how each department works *inside*: accounting runs as an assembly line (pipeline),
  customer care is split into layers (layered)…
- **Bundle** = one way to organise the company + how each department works. The stage returns the **3 best
  bundles**, ranked, and says whether the evidence is enough to recommend one. The architect picks one, or goes on
  without a style.

The order of the steps:

```text
    Weights per quantum from the 4.5 hand-off     → w_q,c; system weights = their mean
S1  Remove styles that cannot be used             → candidate list
S2  Coarse filter with the book's star table      → remaining candidates
S3  Score L1, keep the top 3                      → U_L1
L2  For each top-3 L1, pick a style per quantum   → Final
    Combine into a bundle                         → B
    Check what the first style is rated on        → RECOMMENDED / NOT_ENOUGH_EVIDENCE
L2-V The architect reviews each L1 × L2 pair      → may change the result
     The architect decides                        → APPROVED / REJECTED / NO_STYLE
```

One thing to keep in mind from the start: **no step uses an LLM**. Every number comes from sourced data (the book,
papers, case studies), from the stage 4.5 hand-off and from what the architect declares.

Two parts of the style report v0.13 are **not** in the stage any more (decision of 2026-12-06): the S0 form that turned
H/M/L ratings into weights, because the 4.5 contract accepts per-quantum weights (the current adapter supplies equal weights); and the structural fit
SF in the L1 score, because stage 4.5 already grouped the components on the same edges, stores and must-links.

---

## 1. Weights: taken from the stage 4.5 hand-off

Stage 4.5 (report 4.5, steps 6–7 and Gate B) ends with, for each quantum q, the set S_q of its architectural
characteristics, a must-have flag on each, and reviewed weights w_q,c that sum to 1. Stage 4.6 uses them **as they
are**: it does not ask for H/M/L ratings and derives no weight of its own.

- A characteristic without a weight is a schema error: the hand-off is incomplete.
- Weights that do not sum to 1 are rescaled to sum 1, with the warning `STEP12-WEIGHTS-NOT-NORMALISED` (Gate B should
  have caught it).
- A quantum with no characteristic, or with none that any source rates, is marked `INSUFFICIENT_EVIDENCE` and gets no
  L2 suggestion. The stage does not guess for it.

**The system weights** (for S2 and L1) are not in the hand-off, so the stage derives them: the mean of the quanta's
weights, each quantum counting the same.

```text
w_c = (1/|Q|) · Σ_q w_q,c          (w_q,c = 0 when c is not in S_q)
```

The sum is again 1. A must-have of any quantum is a must-have of the system, since a must-have cannot be traded away
by a weighted score. In the worked example (4 quanta): simplicity (0.20 + 0.40)/4 = 0.15, fault_tolerance
(0.25 + 0.35)/4 = 0.15, overall_cost (0.25 + 0.35)/4 = 0.15, performance 0.1125, reliability 0.1125, elasticity 0.10,
scalability 0.0875, testability 0.075, evolutionary 0.0625.

**Which characteristics a quantum has.** From a run, S_q is the set of qualities of the labels the confirmed 4.5 round
applies on the quantum's components, each quality once: what the reviewer deferred, widened or narrowed there counts
that way here. A deferred label, and one whose quality step 6 could not name (`other`), count for no quantum; the notes
of the profile name them. Quanta grouped by hand have no reviewed labels, so they take the architectural needs of
step 6, and one on the whole system (no component) counts for every quantum.

**Placeholder until stage 4.5 has step 7.** The 4.5 stage in this repo does not derive reviewed weights yet. Until it
does, the hand-off builder (`src/pipeline/style-profile.ts`) gives each quantum's characteristics equal weights
1/|S_q| and says so in its notes. No weight is derived from priorities.

---

## 2. S1: removing styles that cannot be used

This step does not score anything; it only applies hard rules.

- **More than 1 quantum ⇒ the system must be distributed.** Only 4 L1 candidates remain: service_based, event_driven,
  space_based, microservices. Reason: per Richards & Ford, monolithic styles (layered, pipeline, microkernel…) always
  have exactly 1 quantum.
- **Exactly 1 quantum ⇒ the system is monolithic by default**, and L2 = L1. One quantum is one unit to deploy (the
  assumption below), so the 4 styles that run on one node remain: layered, modular_monolith, pipeline, microkernel
  (`single_node` in `style_features.csv`). The other 5 stay in the result as *not considered* (`s1.notConsidered`).
  This is a default, not a rule of the book, whose table also lets a distributed style have one quantum. The
  architect brings them back with a written reason: `"distributed": { "reason": "…" }` in the profile,
  `--distributed "…"` on the command line, or *Include them…* on the screen. All 9 styles are then ranked, and the reason
  is one of the assumptions of the result ([ADR 0021](adr/0021-one-quantum-and-thin-evidence-in-4-6.md)).
- **microservices is never an L2.** A quantum cannot itself be "a microservices system".
- **APPROVED deployment constraints:**
  - "single deployable" removes styles that need several deployment units (service_based, event_driven, space_based,
    orchestration_soa);
  - "multiple" does the opposite, and with one quantum it is reason enough to rank the distributed styles.

  A constraint still UNDER_REVIEW only warns; it removes nothing.
- **A gap with `blocking: true`** stops the stage with the result `INCOMPATIBLE`.

The output states the assumption `QUANTUM_IS_DEPLOYMENT_UNIT`: each quantum is deployed as its own unit.

---

## 3. S2: coarse filter with the book's star table

*Fundamentals of Software Architecture* (Richards & Ford 2020) rates each style from 1★ to 5★ on 11 criteria:
deployability, elasticity, evolutionary, fault tolerance, modularity, overall cost, performance, reliability,
scalability, simplicity, testability.

**Step 1: turn stars into a number from 0 to 1, with 3★ as neutral:**

```text
v = (stars − 1) / 4        1★ → 0,  3★ → 0.5,  5★ → 1
```

**Step 2: compute the fit according to the book:**

```text
F(style) = Σ weight × v
```

**Step 3: apply the filter rules:**
- **Veto:** a style with 1★ on a *must-have* characteristic is removed. Only 1★ vetoes, because stars are a coarse
  rating.
- **Keep** styles whose F is within 0.15 of the best style, and always keep at least 5 styles so that later steps
  still have a choice.
- **Advisory mode:** if the characteristics the book *does* rate carry less than 50% of the total weight (for example
  the architect mainly cares about security, which the book does not rate), S2 removes nothing except vetoes.

The architect's characteristic names are mapped to the book's rows through `char_map.csv`. For example availability =
half fault_tolerance + half reliability; maintainability is split over modularity, testability and evolutionary.
Only this filter reads the file: a row in it is not a rating. S3 and L2 score a characteristic by what the sources say
under its own name (section 4; cost, evolvability, modifiability and maintainability also under the book's names), so
one that no source rates keeps its weight, scores 0.5 for every style and raises `STEP12-UNKNOWN-CHARACTERISTIC`.
`deployment` is such a name and has no row: step 6 uses it for where the system runs, not for how easily it is deployed.

In the worked example only 4 candidates remain after S1, and the "keep at least 5" rule means S2 removes nothing. The
same holds for the 4 styles of a system with one quantum: only a veto removes one of them.

S2 runs on the system weights of section 1.

---

## 4. S3: scoring L1 by pooling evidence (the most important part)

### 4.1 The idea: an average with "2 virtual votes"

For each (style, characteristic) pair there can be several sources of opinion:

| Source | What it says | Weight m |
|---|---|---|
| Book (star table) | v = (stars − 1)/4 | 2 |
| Model A (published ratings, one row per source, style and quality; rows copied from the book's own table are skipped, so the book counts once) | the source's scale mapped to 0..1 | 2 for a table or a figure (EXTRACTED), 1 for a rating read from a sentence or resting on one study (DERIVED), 3 if measured |
| Practice case (a real company changing style) | 1 if it improved, 0 if it got worse | at most 0.5, times confidence and similarity |
| Guideline (advice from practitioners) | 1 if for, 0 if against | 0.5 × confidence |

They are pooled with the **Beta Reputation System** (Jøsang & Ismail 2002), the same kind of formula rating sites
use:

```text
score = (Σ m·x + 1) / (Σ m + 2)
```

**In words:** add up all the votes (each with weight m and value x), then **add 1 virtual "good" vote and 1 virtual
"bad" vote** before taking the average.

Why the 2 virtual votes? Because if a single source says "excellent", we should not trust it 100%. The two virtual
votes pull the score towards 0.5 (neutral) while evidence is thin. The more evidence there is, the less they matter.

**Worked by hand:**

| Situation | Computation | score |
|---|---|---|
| No evidence at all | (0 + 1) / (0 + 2) | 0.5 |
| Book only, 5★ (x = 1, m = 2) | (2 + 1) / (2 + 2) | 0.75 |
| Book only, 4★ (x = 0.75) | (1.5 + 1) / 4 | 0.625 |
| Book only, 3★ | (1 + 1) / 4 | 0.5 |
| Book only, 1★ | (0 + 1) / 4 | 0.25 |

So **with the book alone every score lies between 0.25 and 0.75**, never 0 or 1. This is on purpose: the book is one
source, not the truth.

### 4.2 Combining characteristics: U_char

```text
U_char(style) = Σ weight × score
```

**Real example: event_driven in the worked example** (system weights of section 1)

| Characteristic | Weight | score | Sources | Contribution |
|---|---|---|---|---|
| fault_tolerance | 0.15 | 0.750 | book 5★ | 0.113 |
| performance | 0.1125 | 0.750 | book 5★ | 0.084 |
| overall_cost | 0.15 | 0.500 | book 3★ | 0.075 |
| scalability | 0.0875 | 0.754 | book 5★ + case PC12 | 0.066 |
| reliability | 0.1125 | 0.500 | book 3★ | 0.056 |
| elasticity | 0.10 | 0.500 | book 3★ | 0.050 |
| evolutionary | 0.0625 | 0.760 | book 5★ + cases PC12, PC16 | 0.047 |
| simplicity | 0.15 | 0.244 | book 1★ + case PC16 | 0.037 |
| testability | 0.075 | 0.375 | book 2★ | 0.028 |
| **U_char** | | | | **0.556** |

Compare **microservices**: the book rates its overall_cost and simplicity 1★, and case studies complain about both
(PC01: Amazon Prime Video moved back to a monolith and cut cost by over 90%…). Those two scores drop to about 0.25 and
0.23, which pulls the whole sum down to U_char = 0.515.

### 4.3 N: "how much evidence we are relying on"

```text
N(style) = Σ weight × (total weight m of the evidence)
```

With the book alone N is exactly 2. N < 2 means most of the weight falls on characteristics with almost no evidence.
The stage then raises `LOW_EVIDENCE`: "this score is mostly a guess, do not trust it too much".

Every U score is shown with its N.

### 4.4 Is the evidence enough to recommend a style?

N says how much evidence stands behind a score, not what the evidence is about: a style can have plenty on one
characteristic and none on the rest. So the stage also asks, for the style that ranks first (the system style of the first
bundle), on how much of what matters here it is rated at all:

```text
rated share = Σ weight of the characteristics on which this style itself has evidence
```

A rating of another style does not count, because it says nothing about this one. Below one half (E25) the result is
`NOT_ENOUGH_EVIDENCE` instead of `RECOMMENDED`, and the finding `STEP12-NOT-ENOUGH-EVIDENCE` names the style, the share and
the characteristics nothing rates it on. The ranking stays as information. Exactly one half is enough, and in a near tie
(section 7) the verdict still goes by the first.

**Example:** one quantum with performance 0.4 and deployment 0.6 (where the system runs, which no source rates). Microkernel
ranks first on performance, the only part it is rated on. Its rated share is 40%, so the stage does not recommend it.

With nothing rated for any style there is no ranking: the result is `INCOMPATIBLE`.

---

## 5. The L1 score

```text
U_L1 = U_char
```

The style report v0.13 mixed in a structural fit, U_L1 = 0.8 × U_char + 0.2 × SF, where SF measured how well a style
suits the edges, stores and must-links between quanta. That term is removed: stage 4.5 already chose the quantum
boundaries from exactly that structure (SYNC edges cut, shared stores split, local transactions kept together), so
scoring it again in 4.6 would count the same evidence twice. The edges, stores and must-links still raise the
structure flags (`SYNC_UNDER_EDA`, `L2_STYLE_UNSUPPORTED_BY_STRUCTURE`, `EVENTUAL_ON_ATOMIC`); they no longer change a
score.

- Worked example: event_driven 0.556 > service_based 0.548 > microservices 0.515 > space_based 0.514.
  Top 3 = event_driven, service_based, microservices.

`TOSS_UP`: if ranks 3 and 4 are less than 0.01 apart, it is a coin toss. The architect should look at both. In the
worked example microservices and space_based are 0.001 apart, so both are flagged.

---

## 6. L2: choosing a style per quantum

For **each** L1 in the top 3, and for **each** quantum, every valid L2 style is scored.

### 6.1 Fit: does this style serve the quantum well?

Fit is like U_char but uses the **quantum's weights** from the hand-off, plus an **inheritance** rule:

> If the system style (L1) is distributed, it *already* gives each quantum separate deployment, separate scaling and
> fault isolation. So for the 5 characteristics scalability, elasticity, deployability, fault_tolerance and
> availability, the quantum takes the **higher score** of L1 and L2.

```text
Fit = Σ_{c not inherited} w·score(L2, c) + Σ_{c inherited} w·max(score(L1, c), score(L2, c))
```

**Example: Q2 Order/Payment under L1 = event_driven, trying L2 = service_based.** Q2's weights: reliability 0.45,
testability 0.30, fault_tolerance 0.25.

| c | w | service_based score | Inherited? | Used |
|---|---|---|---|---|
| reliability | 0.45 | 0.625 (4★) | no | 0.625 |
| testability | 0.30 | 0.625 (4★) | no | 0.625 |
| fault_tolerance | 0.25 | 0.625 (4★) | **yes**: event_driven 0.75 | **0.75** |

Fit = 0.45 × 0.625 + 0.30 × 0.625 + 0.25 × 0.75 = **0.656**

### 6.2 C and A: do two styles get along?

Two tables, built by `pnpm compat:build` (`eval/compat-build.ts`) from the inputs in
`knowledge/style-selection/04_compatibility/`. `pnpm compat:build --check` and `eval/compat-build.test.ts` fail when a
committed table differs from what its inputs give, so the tables are never edited by hand. ADR 0010 records why.

Garlan & Shaw (1994, s.3.8) name two ways to combine styles, and each table models one:

| Table | Meaning | Direction |
|---|---|---|
| `style_compatibility.csv`, **C(U, L)** | style L inside one unit (a quantum) of style U: *hierarchical* combination, across levels | directed |
| `style_pair_affinity.csv`, **A(s, t)** | styles s and t organise the same units: combination *at one level* | symmetric |

**Method.** Each style has the seven conceptual features of Abd-Allah (1996) s.6.3 Table 6
(`style_features.csv`) and a set of bridging connectors it uses to reach a unit (`bridging_connectors.csv`).
Abd-Allah's Table 8 (`table8.csv`) says which mismatches a connector can cause against which feature. For C(U, L) the
connectors of U are checked against the features of L; for A(s, t) the connectors of s against t *and* of t against s
(Abd-Allah's group operation joins peers, so both directions count). Two supplementary checks are not in Table 8: D1 (a
distributed style inside one deployable unit of another distributed style) and G1 (a style that brings its own
central orchestrator). Where a feature departs from Table 6 (event-driven, pipeline), `style_features.csv` says why
in its column `deviation_from_table6`.

Each check that fires has a **grade** (`mismatch_decisions.csv`, columns `cross_level` and `peer`, each with its
reason). The grades are the four answers of a review card, with the values of E19:

| Grade | Value | Meaning |
|---|---|---|
| fits_naturally | 1.0 | nothing to do, or a design note (for example the unit's endpoint takes the remote call) |
| extra_effort | 0.7 | works with a known mechanism (message translation, wrapping a shared database) |
| risky | 0.45 | possible but against the grain of one style |
| should_not | 0.1 | **removed** (below c_min = 0.4) |

```text
C (or A) = value of the worst grade among the checks that fire
           two or more distinct `risky` families give `should_not`
```

There is no numeric cost model of mismatches to borrow: Yakimovich, Bieman & Basili (1999) order integration effort
only as ordinal distances. So C and A are ordinal grades, and the four values are design choices (E19), the same
values a reviewer's answer gives. A monolithic upper style is the last level, so C(monolithic, other) is not defined
(rule R0, value 0).

Examples: orchestration_soa inside microservices has C = 0.1 (D1 and G1 are both risky), so it is removed.
Microservices and event-driven at one level have A = 1; Richards & Ford (2025, ch. 15) say event-driven
architecture can be "embedded within other architecture styles", with event-driven microservices as the example. Layered and event-driven at one level have A = 0.1 (#15: one needs one node, the other
several), so layered goes one level down instead.

`compatibility_v3_vs_v4.csv` lists every cell that changed against the v3 table:
18 judgement changes (5 more rows are new, and 10 cells moved only because the grade values replace the v3
penalties). The three corrections behind most of them: event-based has shared data variables in Table 6 (v3 left them out, so #11 fired wrongly); #9/#12 is a
boundary adapter like #15 (v3 charged 0.25 for one and 0 for the other); D1 now depends on distribution only (v3
used a flag that gave service_based × service_based 0.5 but event_driven × event_driven 1). The worked example in
section 6.3 and the parity fixture were computed on the v3 table and still use it (`parity/style_compatibility_v3.csv`).

### 6.3 Final: balancing "fits the quantum" and "fits the system"

```text
Final = Fit − 0.125 × (1 − C)
```

**In words:** a style fully compatible with the system (C = 1) loses nothing. The lower C, the more it loses, at most
0.125.

Q2 under event_driven: service_based has Fit 0.656 and C 0.75, so Final = 0.656 − 0.125 × 0.25 = **0.625**. This is
the highest score, so **Q2 picks service_based**. The runner-up is microkernel at 0.531.

**Where does 0.125 come from?** In the parameter file, π = 0.25 is written on the "star" scale used by the book. But
Beta scores (section 4) are squeezed by half: with the book alone they lie in 0.25–0.75 instead of 0–1. So the penalty
must be squeezed by half too, otherwise C would weigh twice as much as intended:

```text
λ = m_book / (m_book + 2) = 2 / 4 = 0.5
π_β = λ × π = 0.5 × 0.25 = 0.125
```

Every other "gap" threshold is multiplied by λ in the same way. For example the TOSS_UP threshold 0.02 becomes 0.01.

### 6.4 Quantum-level flags

| Flag | Raised when | Meaning |
|---|---|---|
| `L2_TOSS_UP` | the best style beats the runner-up by less than 0.01 | practically a tie; the architect should choose |
| `WEAK_COMPAT` | C < 0.7 | usable, but fitting it into the system will be hard |
| `LOW_FIT` | Fit < 0.5 | no style really suits this quantum |
| `L2_STYLE_UNSUPPORTED_BY_STRUCTURE` | event_driven chosen for a quantum without an internal async edge and a KEEP_SHARED store (it needs both) | the style needs structure the quantum does not have |
| `EVENTUAL_ON_ATOMIC` | an eventual-consistency style (event_driven, space_based) chosen for a quantum with mandatory transactions | data may briefly disagree, which the business does not allow |

With one quantum its style is the system style, and the last three flags are raised in the same way. The first two do
not apply: there is no other L2 style to tie with, and C = 1.

---

## 7. Bundle: combining and ranking

```text
Q = mean Final of the style chosen for each quantum
B = 0.5 × U_L1 + 0.5 × Q
```

Half the score for "the whole system suits this style", half for "each department lives well inside it" (E14,
μ = 0.5).

**Example: the event_driven bundle.**
- Final per quantum: Q1 0.650, Q2 0.625, Q3 0.637, Q4 0.669, so Q = **0.645**.
- B = 0.5 × 0.556 + 0.5 × 0.645 = **0.601**.

| Rank | L1 | U_L1 | Q | **B** | Coherence | Distinct L2 styles |
|---|---|---|---|---|---|---|
| 1 | event_driven | 0.556 | 0.645 | **0.601** | 0.838 | 4 |
| 2 | microservices | 0.515 | 0.648 | **0.581** | 0.875 | 4 |
| 3 | service_based | 0.548 | 0.596 | **0.572** | 0.700 | 4 |

service_based is second by U_L1 but third by B: under it two quanta take a style with C = 0.5, so its Q is lowest.

- **Coherence:** the mean C of the chosen styles, i.e. how well the whole bundle fits together.
- **Distinct L2 styles:** the more there are, the more kinds of style the operations team must know, i.e. higher
  operating cost.
- **`SYNC_UNDER_EDA`:** L1 is event-driven but synchronous edges between quanta remain.
- **No clear winner:** the first bundle leads the next by less than 0.01 in B. The stage reports it
  (`STEP12-NO-CLEAR-WINNER`): read the order of those bundles as a tie, not as a recommendation.

### Reading the numbers correctly

- **B = 0.60 does not mean "60% fit".** Beta scores are always pulled towards 0.5 when evidence is thin. What matters
  is the **ranking and the gaps** between bundles.
- Always read U together with N. A high score with a low N deserves caution.

---

## 8. L2-V: the architect reviews each pair without looking at numbers

Each (L1, quantum) pair has a **review card**. The architect answers in plain words, and the stage turns the answer
into C:

| Answer | C used |
|---|---|
| Fits naturally, everyone does it | 1.0 |
| Works, but takes effort | 0.7 |
| Risky, avoid if possible | 0.45 |
| Should not be done | 0.1 (removed) |

The card shows **how each answer would change the result**. For example on the card microservices × Q3 Notification,
where the stage proposes layered:
- Answering "fits naturally" keeps layered.
- Answering "takes effort" switches to microkernel. The two styles are only 0.001 apart, so this is a real tie.

**A card is required** when the answer could change the result, or when no source supports that style pair. In the
worked example all 12/12 cards are required, because only the pair microservices ⊃ layered has a source (Richardson
2018).

An answer has one of two scopes:
- **"This project only":** L2 is rerun with the new C right away.
- **"Propose a change to the shared table":** queued for the expert panel; the current result does not change.

Finally the architect picks a bundle (`HUMAN_APPROVED`), goes on without a style (`HUMAN_NO_STYLE`,
[ADR 0014](adr/0014-going-on-without-a-style.md)) or rejects (`HUMAN_REJECTED`, preferably with a reason). Without enough
evidence, or without a bundle, going on without a style is the main way on. A bundle of a `NOT_ENOUGH_EVIDENCE` result can
still be approved; the stage then says how much of the weight sources rate that style on. Each decision is appended;
earlier decisions are never overwritten.

---

## 9. "Is this result robust?" indicators

| Indicator | What it measures | Worked example |
|---|---|---|
| `weightSensitivity` | Raise or lower each system weight by 10%: share of trials that keep the same top 3 | 0.722 |
| `bundleOrderStability` | Try 9 settings π ∈ {0.15, 0.25, 0.4}, μ ∈ {0.3, 0.5, 0.7}: share that keep the bundle order | 0.667 (μ = 0.7 swaps ranks 2 and 3) |
| `sourceAgreement` | Kendall τ: when each source (book / Model A / practice) is used alone, do the rankings agree? 1 is full agreement, −1 opposite, null not enough data to compare | book ~ practice = 1 |

If a small change to a parameter flips the ranking, the architect should weigh the choice themselves instead of
trusting the stage.

---

## 10. Who sets each number

| Code | Who | Value | Used in |
|---|---|---|---|
| A1, A2 | architect, in stage 4.5 | weights w_q,c and must-have flags (the hand-off) | S2, S3, L2 |
| A7 | architect | answers on review cards | L2-V |
| E1 | expert | source weight: book 2, Model A 2/1/3, case ≤ 0.5, guideline 0.5·conf | S3 |
| E2 | expert | virtual votes α = 1 | S3 |
| E3–E5 | expert | keep band 0.15, keep ≥ 5, advisory mode < 0.5 | S2 |
| E11 | expert | 5 inherited characteristics | L2 |
| E12 | expert | π = 0.25, so π_β = 0.125 | L2 |
| E14 | expert | μ = 0.5 | Bundle |
| E16, E17 | expert | mismatch grades (`mismatch_decisions.csv`), thresholds 0.85/0.6/0.4 | C, A |
| E19 | expert | 1.0 / 0.7 / 0.45 / 0.1 for the 4 answers | L2-V |
| E25 | expert | sources must rate the first style on at least 0.5 of the system weight | state of the result (4.4) |
| D2 | data-entry expert | modular_monolith star row (currently a **placeholder**) | S2, S3 |

To change a parameter, edit its row in `knowledge/style-selection/parameters.csv` and rerun; no code change is
needed. Update the description in `expert_parameters.csv` too: a test checks the two files agree.
Most E# values are **design choices**, not yet calibrated on real data. Report §6.3 lists them as future work.

---

## 11. Can the TS port be trusted?

The TypeScript port is compared with the report's original Python engine, run with η = 0 and the mean of the
quanta's weights as system weights (the engine still has S0 and SF; with η = 0, U_L1 is U_char exactly):

```bash
pnpm eval:style
```

Results on 60 randomly generated profiles (2–6 quanta):
- **60/60** profiles agree on every number to 1e-9.
- **654/654** L2 choices are the same.
- The §5 worked example gives the numbers above (gold CSVs in `knowledge/style-selection/worked-example/`, written
  by `parity_oracle.py <engine dir> --worked-example`).

The only difference is deliberate. A value that is exactly on a threshold in theory (N = 2 with the book alone, Fit =
0.5) can come out of Python's float sum as 1.9999999999999998 or 0.49999999999999994 and wrongly raise `LOW_EVIDENCE`
or `LOW_FIT`. The TS port compares thresholds with a 1e-9 margin, so it does not.

---

## 12. Style combinations per level (ADR 0011)

Real systems rarely use one style per level: "microservices + event-driven" or "microkernel + layered" are common.
`pnpm style` therefore also prints **combination plans** (`combinations` in `output.json`), next to the bundles.

**Levels.** Level 1 is the system, level 2 each quantum, level 3 the inside of one deployment unit of that quantum.
At each level the stage picks a **combination of 1 to 3 styles** (E24 `combo_max_size`).

**Tiers.** A style is *distributed* if `style_features.csv` says `multiple_nodes` (service-based, event-driven,
space-based, orchestration SOA, microservices), otherwise *atomic* (layered, modular monolith, pipeline, microkernel).
One combination stays within one tier: an atomic style next to a distributed one describes the level below, so it
is chosen there. With more than one quantum, level 1 must be distributed. With one it is atomic, as S1 leaves it, unless
the architect brought the distributed styles back.

**The loop.** If the chosen combination is distributed, the stage goes one level down and chooses again; if it is
atomic, it stops (`[atomic]`). The deepest level (E24 `combo_max_depth`, 3) takes atomic styles only, so the loop
always ends.

**Score of a combination S at one level** (defaults, replaceable through `CombinationScorer` in `combine.ts`).
**Status: design choice, not validated.** No paper yet supports this formula as a whole: the max over members, the
min over pairs, the penalty terms and ρ are choices to be checked against literature and real systems (item 7).

```text
Fit(S)      = Σ_c w_c · OWA_α{score(s, c) : s ∈ S}   α = 1: the best member (max); α = 0.5: the mean of members
Cohesion(S) = min over pairs {s,t} ⊂ S of A(s, t)    intra-level fit (1 for one style)
Cross(S)    = min over u ∈ upper, s ∈ S of C(u, s)   inter-level fit with the combination one level up (1 at level 1)
Final(S)    = Fit − π_β·(1 − Cohesion) − π_β·(1 − Cross) − ρ·(|S| − 1)
```

A pair or a cross value below `c_min` makes the combination inadmissible. `ρ` (E24 `combo_size_penalty`, 0.02) keeps
an extra style only when it adds more fit than it costs. Characteristics in E11 keep the upper level's score when it is
higher, as in L2. `A(s, t)` comes from `04_compatibility/style_pair_affinity.csv`; until that file exists it is
`min(C(s,t), C(t,s))` of the nesting table and the stage says so (`STEP12-AFFINITY-PLACEHOLDER`).

**Plans.** The 3 best level-1 combinations each start a plan; below them the best combination is taken per scope.
A plan scores `B = μ·Final(level 1) + (1 − μ)·mean over quanta of the mean Final along the quantum's path`.

**What the literature says about this formula** (search of 06/12/2026; "read" = the passage itself was read,
"relayed" = read by another session of this project and not re-checked here, "not opened" = known only from a search).

| Part | Status | Sources |
|---|---|---|
| Σ_c w_c · … (additive over characteristics) | Same additive model as L1 and L2; no new claim | — |
| max over members per characteristic | **Design choice. The sources read argue against treating it as established.** | Farshidi et al. 2020 (JSS, arXiv 2005.08393) §3.8.1, read: pattern combinations "are more than aggregates of their elements", and a paired pattern can have entirely different characteristics. Harrison & Avgeriou 2007 (ECSA, LNCS 4758) §3.1 and §6, read: how patterns jointly affect quality attributes "has not been explored in detail". Crnkovic & Larsson §2, read: how a system attribute follows from its parts depends on the attribute (directly composable, architecture-related, derived, usage-dependent, environment). Canfora et al. 2005 (GECCO) Table 1, read, after Cardoso 2002: composite QoS uses a different function per attribute (sum, product, max) |
| min over pairs (Cohesion, Cross) | Partly supported: weakest-link reading of mismatch; no numbers | Abd-Allah 1996 §7.3–7.4.1, relayed: any mismatch is a potential failure of the composition. Schiex, "Possibilistic constraint satisfaction problems" (arXiv 1303.5427; year not given on the page), read: a labelling's degree in a possibilistic CSP is the inf over its constraints. Dubois, Fargier & Prade 1996: not opened |
| max, min, mean as one family | Framing only | Yager 1988 (IEEE SMC 18(1)) OWA: max, min and mean are special cases with orness 1, 0 and 0.5; known here from a summary only |
| grade values 1 / 0.7 / 0.45 / 0.1 | Design choice (E19); the source supports an ordinal scale only | Yakimovich, Bieman & Basili 1999 (ICSE), relayed |
| π_β(1 − x) penalties, ρ per extra style | Design choice; no source found | — |

Consequence: the thesis presents the combination score as a design choice, not as a
validated formula. Two checks would make it defensible: (1) rerun the plans with the aggregate set to the mean and to
OWA weights between max and mean, and report whether the top plans change; (2) compare the plans with the
combinations of publicly documented systems.

**The orness α (E24 `combo_orness`).** The member scores are combined by an OWA operator (Yager 1988) with orness
α, the mix of max, mean and min whose orness is exactly α: `(2α − 1)·max + (2 − 2α)·mean` for α ≥ 0.5 and
`(1 − 2α)·min + 2α·mean` below. α = 1 (the default) is the max above. α is the one number that says how much a
combination rewards complementary strengths. The project chooses its value.

*Proved (short argument, `reasoning`):* with α ≤ 0.5, a combination never has a higher level-1 Final than its best
member alone. OWA_α ≤ mean, so Fit(S) ≤ Σ_c w_c · mean_s score(s, c) = mean_s Fit({s}) ≤ max_s Fit({s}); Cohesion ≤ 1
and the size penalty is ≥ 0 only lower Final(S), and at level 1 Cross = 1 for every candidate. So the model can only
recommend mixing styles if it assumes the members complement each other (α > 0.5). Tested in `step.test.ts`, with
α = 1 as the control in which some combinations do beat their best member.
