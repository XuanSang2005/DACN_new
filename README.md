<div align="center">

# Component Model Studio

**From structured Solution Architect requirements to a reviewed UML component diagram — with every component traced back to the requirement it comes from.**

[![CI](https://github.com/XuanSang2005/DACN_new/actions/workflows/ci.yml/badge.svg)](https://github.com/XuanSang2005/DACN_new/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1f4fe0.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)
![Node](https://img.shields.io/badge/node-%E2%89%A524-339933?logo=node.js&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-runs-4169e1?logo=postgresql&logoColor=white)

<img src="docs/images/result.png" alt="The result screen: an initial component diagram with open Solution Architect questions pinned to the components they affect, and the review panel" width="900">

</div>

Component Model Studio is the implementation of a capstone project at Ho Chi Minh City University of Technology
(HCMUT): *An Automated Platform for Generating UML Component and Deployment Diagrams from Solution Architect
Requirements*. It takes a Solution Architect's requirements as structured JSON, asks the Solution Architect what is missing, and builds an
**initial logical component model** step by step with an LLM — then renders it with PlantUML for a human to review.

The LLM only proposes. Code assigns every ID, checks every reference, derives every reverse relation and coverage
number, and labels each record `explicit`, `inferred` or `unknown`. Nothing the Solution Architect did not say is presented as a
fact, and nothing is decided without the reviewer.

> **Status.** Stages 4.2 (requirement analysis and clarification) and 4.3 (initial component model) of the design
> are implemented end to end. The style-selection engine of stage 4.6 runs from the command line on a quantum
> profile (`pnpm style`). Stages 4.4 (advisory LLM review), 4.5 (quantum identification: reviewed rounds,
> candidates and a confirmed selection), 4.6 (style recommendation on the accepted revision), 4.7 (system-wide
> integration: connectors between quanta and checks in code) and 4.8 (deployment model from one facts call and code;
> it needs a computed 4.7 output), [ADR 0007](docs/adr/0007-integration-and-deployment-stages.md), run as unreleased
> previews; stages 4.4–4.8 are shown as locked in the UI.

## Contents

- [Highlights](#highlights)
- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Evaluation](#evaluation)
- [Project structure](#project-structure)
- [Developer guide](#developer-guide)
- [Scope and limitations](#scope-and-limitations)
- [Contributing](#contributing) · [License](#license) · [Acknowledgements](#acknowledgements)

## Highlights

- **Traceable by construction.** Every component, responsibility and dependency carries its source requirements, or
  is labelled `inferred` / `unknown`. Coverage of requirements and acceptance criteria is computed, not claimed.
- **Clarification first.** Step 1 finds gaps and conflicts and asks the Solution Architect, with three answer options and a
  recommended one per question. If the Solution Architect skips a question, the pipeline goes on with the recommended option as a
  flagged *assumption*: records that rest on it are `unknown`, and the question stays open on the diagram
  ([ADR 0003](docs/adr/0003-question-options-and-assumed-answers.md)).
- **Small, checked LLM calls.** Each step makes a few small structured-output calls (strict JSON Schema generated
  from Zod). Bad records are isolated with a finding; the rest of the response is kept.
- **Patch, don't regenerate.** Restructuring proposes patch operations (split, merge, move, update) on the current
  model; at most two passes of restructure → re-analysis, each stored as an immutable revision.
- **Review per revision.** Accept or reject a revision with a comment; earlier revisions are never overwritten.
- **Reproducible.** Runs replay cached LLM responses by default, so the same input and answers give the same model;
  `--fresh` calls the LLM again. Every request, raw response and finding is stored with the run.
- **Accounts.** Sign up with email and password or with GitHub; each user sees only their own cases and runs,
  and the three shipped cases are shared examples ([ADR 0004](docs/adr/0004-accounts-and-per-user-data.md)).
- **Measured.** `pnpm eval:stability` reports coverage, unsupported edges, label shares, grouping stability across
  runs and cost from the stored runs, without calling the LLM.

<p align="center">
  <img src="docs/images/clarify.png" alt="The clarification screen: questions for the Solution Architect with three options and a recommended one" width="49%">
  <img src="docs/images/history.png" alt="The run history screen: every run of a case with its state, result, open questions and cost" width="49%">
</p>

## How it works

```mermaid
flowchart LR
  IN[/"Solution Architect requirements<br/>(JSON)"/] --> S0[0 · Validate input]
  S0 --> S1[1 · Clarify]
  S1 -->|questions| SA((Solution Architect))
  SA -->|answers, or recommended<br/>option as assumption| S2[2 · Operations<br/>& workflows]
  S2 --> S3[3 · Components]
  S3 --> S4[4 · Mapping]
  S4 --> S5[5 · Interactions]
  S5 --> S6[6 · Characteristics]
  S6 --> S7[7 · Restructure]
  S7 -->|"new revision<br/>(≤ 2 passes)"| S5
  S7 --> S8[8 · Render<br/>PlantUML → SVG]
  S8 --> S9[9 · Review<br/>accept / reject]
```

| Step | What it does | LLM | Report |
|---|---|:---:|---|
| `0-input` | Validates the requirements JSON (schema and program checks) | – | 3.2 |
| `1-clarify` | Finds gaps and conflicts; one question per decision, three options, one recommended | ✓ | 4.2 |
| `2-workflows` | Business operations (actors, data read/written, rules) and light workflows | ✓ | 4.3.2 |
| `3-components` | Groups operations into initial logical components; states responsibilities | ✓ | 4.3.2 |
| `4-mapping` | Maps every requirement and acceptance criterion to components | ✓ | 4.3.3 |
| `5-interactions` | Dependencies between components and scenario walkthroughs | ✓ | 4.3.4 |
| `6-characteristics` | Quality needs per operation; boundary proposals only when needs differ | ✓ | 4.3.5 |
| `7-restructure` | Patch operations on the model; a merge keeps every obligation ([ADR 0013](docs/adr/0013-merged-responsibilities-keep-every-obligation.md)); loops back to 5–6 at most twice | ✓ | 4.3.5 |
| `8-render` | Model → PlantUML → SVG; checks the drawing against the model | – | 4.3.6 |
| `9-review` | Accept / reject a revision with a comment, appended per revision | – | 4.3.6 |
| `11-quantum` | Groups the accepted revision's components into quanta: reviewed rounds, five-axis solver, LLM partitions and quantum count, guard, confirmed selection ([ADR 0006](docs/adr/0006-quantum-stage-in-repo.md)) | ✓ | 4.5 |
| `12-style` | From the 4.5 hand-off (quanta with weights w_q,c): top 3 system styles (L1), one style per quantum (L2) each, ranked bundles, review cards, decision ([ADR 0009](docs/adr/0009-style-weights-from-quantum-handoff.md)), which may be to go on without a style ([ADR 0014](docs/adr/0014-going-on-without-a-style.md)) | – | 4.6 |
| `13-integration` | From the confirmed quanta: connectors with the saga cell, obligations, scenario checks, reflexion / mismatch / quality findings in ATAM vocabulary, resolutions and decision | – | 4.7 |
| `14-deployment` | One call for sourced deployment facts; code derives environment, nodes, artifacts (UML manifest → deploy), paths from 4.7 connectors; three check tiers; nested-node PlantUML ([ADR 0007](docs/adr/0007-integration-and-deployment-stages.md)) | ✓ | 4.8 |

Every LLM step follows the same contract: **prompt → strict JSON Schema call → normalize → validate per record →
code assigns IDs**. Checks come in three layers with three consequences:

| Layer | Checks | On violation |
|---|---|---|
| Shape | Parses, right types, required fields | Prevented by structured output with a shallow schema |
| Reference | IDs point at things that exist | The LLM picks IDs from a per-call `enum`; a stray reference is dropped with a finding |
| Meaning | Missing mapping, unsupported edge, duplicate responsibility | Never blocks — a finding with a severity, attached to the record |

## Quick start

**Prerequisites:** Node.js ≥ 24, pnpm 10, PostgreSQL ≥ 14, Java 17+ (for PlantUML), and optionally Graphviz.

```bash
git clone https://github.com/XuanSang2005/DACN_new.git && cd DACN_new
pnpm install
cp .env.example .env          # set LLM_BASE_URL, LLM_API_KEY, LLM_MODEL (any OpenAI-compatible endpoint)
curl -fsSL -o tools/plantuml.jar \
  https://repo1.maven.org/maven2/net/sourceforge/plantuml/plantuml/1.2026.10/plantuml-1.2026.10.jar
pnpm db init                  # creates the database in DATABASE_URL and its tables
pnpm ui                       # builds the UI and serves it with the API at http://127.0.0.1:8787
```

Open the address, create an account on the sign-up page and start a run on one of the example cases.

<p align="center"><img src="docs/images/landing.png" alt="The landing page drawn as an engineering sheet: the biking2 component model across a framed drawing, the headline Requirements in, Architecture out as a section line, and a title block with Drawn LLM, Checked Code, Approved You and the sign-up button" width="800"></p>

<details>
<summary><b>Optional: sign in with GitHub</b></summary>

Register an OAuth App at <https://github.com/settings/developers> with the callback URL
`http://127.0.0.1:8787/api/auth/github/callback` (or `<APP_URL>/api/auth/github/callback` when the app is served
elsewhere), then set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and, if needed, `APP_URL` in `.env`. The
"Continue with GitHub" button appears once both are set.

</details>

<details>
<summary><b>Runs made before accounts existed</b></summary>

Runs stored before accounts were added, and runs started with `pnpm run-case` from the command line, have no owner
and are visible to nobody. Give them to your account once:

```bash
pnpm user claim you@example.org
```

</details>

Or run a case from the command line:

```bash
pnpm run-case clinic                       # steps 0–8; replays cached LLM responses when it can
pnpm run-case biking2 --fresh              # call the LLM again for every step
pnpm run-case clinic --phase clarify       # steps 0–1 only, then answer in the UI
```

Three cases ship with the repo: `clinic` (5 requirements, Vietnamese, hand-written gold fixtures for every step),
`mama-crm` (51 requirements) and `biking2` (34 requirements), both converted from the public
[arc42 examples](https://github.com/arc42/examples.arc42.org-site) with their reference architectures for comparison.

Stage 4.6 (architecture style selection) runs on the stage 4.5 hand-off — quanta with their characteristics and
reviewed weights w_q,c, the edges, stores and local-transaction must-links between them — without an LLM. It derives
no weight of its own (the system weights are the mean of the quanta's) and has no structural-fit term, since stage 4.5
already grouped the components on that structure:

```bash
pnpm style knowledge/style-selection/worked-example/quanta.json                    # report §5, 4 quanta
pnpm style <quanta.json> --review <answers.json> --decide <decision.json>          # L2-V answers, then approve
pnpm style --run clinic/<run id>                                                   # profile from a run and its confirmed 4.5 selection
pnpm style --run clinic/<run id> --groups '[["C1","C4"],["C2"],["C3"]]'             # quanta by hand, before a selection exists
```

It writes `input.json`, `output.json` (weights, L1 ranking, bundles, review cards, diagnostics), `findings.json`
and an append-only `decisions.json` to `out/style/<system id>/`. Each decision records the hash of the
recommendation it was made on, and that recommendation, with its input and review answers, is kept in
`recommendations/<hash>.json`, so a later run does not lose it. [`docs/style-selection-formulas.md`](docs/style-selection-formulas.md)
explains every number it prints, in plain words, on the worked example.

> **Graphviz** (`brew install graphviz`) gives step 8 the `dot` layout. Without it step 8 falls back to `smetana`
> and records the finding `STEP8-LAYOUT-FALLBACK`. `pnpm test` needs neither a database nor an LLM.

> **Stage 4.4 and 4.5 settings.** The advisory LLM review (4.4) and the two LLM calls of 4.5 (partitions, quantum
> count) use the same `LLM_*` settings. With Ollama or another local server, set `LLM_CONTEXT_TOKENS` to the server's
> context window (default 16384) and start Ollama with `OLLAMA_CONTEXT_LENGTH` at least as large; a cloud provider
> needs neither (the review assumes 128000 tokens unless `LLM_CONTEXT_TOKENS` says otherwise). Stage 4.5 needs
> nothing else: it runs in this repository, without Quantum Studio or Python.

## Evaluation

A benchmark on `biking2` — a case none of the prompts were tuned on — compared three runs of the previous version
with three runs of the current one. The Solution Architect answered nothing, so every model rests partly on assumptions. Two
independent LLM judges graded the six final models blind, against the requirements and the published reference
architecture.

| | Previous | Current |
|---|:---:|:---:|
| Blind quality score (0–10, mean of two judges) | 5.4 | **7.8** |
| Responsibilities citing a source that does not support them | 8 · 8 · 12 | **0 · 0 · 0** |
| Unsupported statements not marked `unknown` | 11–15 | **2–5** |
| Recommended options that invent numbers or scope | 2 · 2 · 5 | **1 · 0 · 0** |
| Grouping of functional requirements into components, agreement across runs (Jaccard) | 0.67 | **1.00** |
| Dependencies without a source requirement | 0–17 % | **0 %** |

Reproduce the numbers from stored runs (no LLM calls):

```bash
pnpm eval:stability biking2 --runs <run-a>,<run-b>,<run-c>
```

It writes a Markdown report and `out/eval/stability/<timestamp>-<case>/summary.json`, and counts only runs that
called the LLM fresh, so replayed runs cannot inflate stability.

**Whole pipeline, 4.2 → 4.8 (2026-12-05).** Each shipped case ran once with Claude Opus 5.5 (`claude-opus-5-5`, OpenAI-compatible
endpoint, reasoning `low`): `clinic` with its `answers.json` (one Solution Architect answer), `mama-crm` and `biking2`
with none, so their models rest on the recommended options as assumptions. Every LLM call was fresh except step 1 of
`clinic`, replayed from the cache. **The reviewer decisions of 4.4–4.8 were made by a script**
(`eval/pipeline-carry.ts`), recorded as "evaluation script", not by a Solution Architect: accept the final revision,
take the 4.5 prefill unchanged and confirm option A, answer every required 4.6 card `fits_naturally` (none was
required) and approve the top bundle, keep 4.7 warnings outstanding and approve, approve 4.8 without reviewing its
facts (so every 4.8 approval is provisional). No stage refused. Every relationship has a source requirement. In all
three cases the 4.5 solver and guard settled on **one quantum** (the LLM proposed up to 2–4; the guard caps a count that
would cut a SYNC or `unknown`-mode edge), so 4.7 has no connectors and its reflexion check is trivially convergent; 4.6
still ranks a distributed L1 style first for that single quantum, a result to examine rather than a validated
recommendation. The three runs took 92 calls, 1.15 M tokens and 29 minutes of LLM time; steps 2–7 are 87 % of the
tokens.

| | `clinic` | `mama-crm` | `biking2` |
|---|:---:|:---:|:---:|
| Run id | `eval-clinic-2026-12-05` | `eval-mama-crm-2026-12-05` | `eval-biking2-2026-12-05` |
| Requirements FR / NFR / constraints | 2 / 2 / 1 | 19 / 19 / 13 | 9 / 9 / 16 |
| Acceptance criteria | 10 | 0 | 0 |
| 4.2 issues / questions to the Solution Architect | 8 / 7 | 11 / 9 | 11 / 9 |
| 4.2 questions by need | component_modelling 6 · later 1 | component_modelling 8 · later 1 | component_modelling 6 · later 3 |
| 4.2 gold: must-raise hit · questions on what the input says | 1/1 · 0 | no gold | no gold |
| Acceptance criteria after step 4: covered · partial · mapped | 60 % · 0 · 60 % | none in input | none in input |
| Acceptance criteria, final revision: covered · partial · mapped | 60 % · 0 · 60 % | none in input | none in input |
| Requirements, final revision: covered · partial · system-wide · mapped | 60 % · 0 · 2 · 60 % | 51 % · 0 · 25 · 76 % | 35 % · 0 · 22 · 41 % |
| Components (+ external systems) · responsibilities | 4 (+0) · 14 | 11 (+2) · 53 | 4 (+2) · 27 |
| Relationships · without source requirement | 3 · 0 (0 %) | 42 · 0 (0 %) | 2 · 0 (0 %) |
| Relationship basis | inferred 2 · unknown 1 | inferred 23 · unknown 10 · explicit 9 | explicit 2 |
| `unknown` share (responsibilities + relationships) | 24 % | 18 % | 24 % |
| Final revision · loop stop · open issues · open questions | 2 · no_issues · 0 · 7 | 2 · limit · 5 · 9 | 2 · limit · 1 · 10 |
| Relationship modes | sync 3 | unknown 31 · sync 11 | unknown 2 |
| Data policies (step 2) | splittable 3 · keep_shared 2 | splittable 18 · keep_shared 9 | splittable 9 · keep_shared 2 |
| 4.4 Human Review (scripted) | accept rev 2 | accept rev 2 | accept rev 2 |
| 4.5 components · edges · stores | 4 · 3 · 5 | 11 · 36 · 27 | 4 · 0 · 11 |
| 4.5 search · feasible · frontier | OPTIMAL · 15 · 1 | OPTIMAL · 678570 · 2 | OPTIMAL · 15 · 1 |
| 4.5 LLM partitions proposed · valid · agreeing (leader?) | 3 · 3 · 3 (yes) | 3 · 3 · 3 (yes) | 3 · 3 · 3 (yes) |
| 4.5 LLM count proposals · capped by guard | 1, 2 · 1 | 1, 2, 3 · 2 | 2, 1, 4 · 0 |
| 4.5 confirmed quanta (option, guard) | 1 (A, PASSED_WITH_WARNINGS) | 1 (A, PASSED_WITH_WARNINGS) | 1 (A, PASSED_WITH_WARNINGS) |
| 4.6 state · top L1 · required cards | RECOMMENDED · microservices · 0 | RECOMMENDED · event_driven · 0 | RECOMMENDED · microservices · 0 |
| 4.6 decision (scripted) | HUMAN_APPROVED microservices | HUMAN_APPROVED event_driven | HUMAN_APPROVED microservices |
| 4.7 connectors | 0 (–) | 0 (–) | 0 (–) |
| 4.7 findings by family | quality 2 | quality 1 | quality 5 |
| 4.7 findings by severity | info 2 | info 1 | info 5 |
| 4.7 reflexion convergent · divergent · absent | 3 · 0 · 0 | 36 · 0 · 0 | 0 · 0 · 0 |
| 4.7 obligations · placed (assigned or deployment) | 3 · 100 % (assigned 2 · deployment 1) | 32 · 100 % (assigned 28 · deployment 4) | 25 · 100 % (assigned 23 · deployment 2) |
| 4.7 decision (scripted) | HUMAN_APPROVED | HUMAN_APPROVED | HUMAN_APPROVED |
| 4.8 facts by kind | 6: load 2 · none 2 · data_residency 1 · location 1 | 33: none 21 · isolation 2 · load 2 · availability 1 · client 1 · data_residency 1 · database_product 1 · location 1 · operating_system 1 · runtime 1 · scaling 1 | 28: none 19 · availability 2 · client 2 · location 2 · load 1 · operating_system 1 · runtime 1 |
| 4.8 fact basis | explicit 5 · unknown 1 | explicit 31 · inferred 1 · unknown 1 | explicit 24 · unknown 3 · inferred 1 |
| 4.8 nodes · artifacts · paths | 1 · 2 · 0 | 4 · 5 · 3 | 5 · 6 · 4 |
| 4.8 node kinds | unknown 1 | external_node 2 · client_device 1 · virtual_machine 1 | client_device 2 · external_node 2 · unknown 1 |
| 4.8 findings by rule | warning:STEP14-PROVISIONAL 1 | info:STEP14-PATH-WITHOUT-CONNECTOR 3 · warning:STEP14-DATA-LEAVES-ENVIRONMENT 2 · warning:STEP14-CONSTRAINT-UNRESOLVED 1 · warning:STEP14-PROVISIONAL 1 | info:STEP14-PATH-WITHOUT-CONNECTOR 4 · warning:STEP14-PROVISIONAL 2 |
| 4.8 explicit nodes · explicit deployments | 0 % · 0 % | 100 % · 100 % | 80 % · 67 % |
| 4.8 decision (scripted) | HUMAN_APPROVED (provisional) | HUMAN_APPROVED (provisional) | HUMAN_APPROVED (provisional) |
| Stages refused | none | none | none |
| LLM 4.2: calls · tokens · seconds | 1 (1 replayed) · 6k · 0 s | 1 · 12k · 48 s | 1 · 9k · 37 s |
| LLM 4.3 (steps 2–7) | 23 · 199k · 321 s | 26 · 536k · 787 s | 25 · 267k · 390 s |
| LLM 4.5 (partitions, count) | 4 · 19k · 45 s | 4 · 56k · 52 s | 4 · 23k · 38 s |
| LLM 4.8 (facts) | 1 · 4k · 5 s | 1 · 9k · 15 s | 1 · 7k · 13 s |
| LLM total | 29 (1 replayed) · 228k · 370 s | 32 · 612k · 902 s | 31 · 305k · 478 s |

Not measured here: seeded-gap recall (not run); question precision (the `clinic` gold only checks that the
who-may-cancel gap is raised and that the given peak load is not asked again; no case has a per-question label of
"needs the Solution Architect"); stability (not rerun: one run per case, see the `biking2` numbers above); agreement of
the 4.8 model with the Architecture KB reference; the advisory LLM review of 4.4 (not run). `mama-crm` and `biking2`
have no acceptance criteria, so their coverage is given per requirement.

```bash
pnpm run-case <case> --run <id>                         # 4.2–4.3
pnpm tsx eval/pipeline-carry.ts <case> <id>              # 4.4–4.8 with scripted decisions (eval/carry.json in the run)
pnpm tsx eval/pipeline-report.ts [<case>/<id> ...]       # the table above, also out/eval/pipeline/<timestamp>/
```

The style stage (4.6) is checked against the reference engine of its design (the Python engine behind the style
report, v0.13, run with η = 0 and the mean of the quanta's weights as system weights) on 60 seeded random quantum
profiles of 2–6 quanta, stored with the engine's results in `knowledge/style-selection/parity/cases.json`:

```bash
pnpm eval:style      # agreement per level and run time; the same check runs in pnpm test
```

| | Result |
|---|:---:|
| Profiles where every number agrees with the engine to 1e-9 | 60 / 60 |
| Same L1 order · same bundle order | 60 / 60 · 60 / 60 |
| Same L2 style per quantum and system style | 654 / 654 |
| Report §5 worked example (engine with η = 0, system weights the mean of the quanta's) | reproduced |
| Time per run, with the 9-setting sensitivity sweep and review cards | median 8 ms, p95 18 ms (2–6 quanta) |

The one difference is deliberate: a value exactly on a threshold in theory (N = 2 with book evidence only, Fit = 0.5)
can come out of the engine's float sum as 1.9999999999999998 or 0.49999999999999994 and raise `LOW_EVIDENCE` or
`LOW_FIT` (once in the 60 profiles); the TS stage compares thresholds with a 1e-9 margin.

What the parity covers, and what it does not:

| Checked against the engine | Checked only by `src/steps/12-style/step.test.ts` |
|---|---|
| Evidence pooling (book, Model A, practice cases, guidelines), U_L1 = U_char and N, L1 order | The S1 deployment-unit gate (`deploymentUnits`) and `gaps`, which the generator never produces |
| L2 Fit, C, Final, exclusions, the L2_TOSS_UP / WEAK_COMPAT / LOW_FIT flags | Reading and rescaling the hand-off weights, S2 veto and filter, the interface and structure flags the engine does not have |
| Bundles: Q, B, coherence, distinct L2 styles | L2-V review cards and answers, and the architect's decision |

The engine is not in this repo: it lives in the stage's deliverables (`style_selection/engine`). The fixture was
produced with `l2_bundle.py` sha256 `e18717207be1…` and `s3_pooling.py` sha256 `7396200b0ea5…`, reading this repo's
`knowledge/style-selection/` rather than the engine's own copy of the data, and rerunning
`knowledge/style-selection/parity/parity_oracle.py <engine dir> cases.json 60 20261202` reproduces it byte for byte.
The engine still has S0 and the structural fit; the oracle sets η = 0 (U_L1 is then U_char exactly), gives it no
structure signals, and passes the mean of the quanta's weights as system weights, as `step.ts` computes them.

## Project structure

```text
src/          Pipeline and API (Node, TypeScript)
  contracts/    Shared types (Zod): input, operation, component, relationship, mapping, finding, patch
  core/         Pure code: ID assignment, reference checks, patch application, dependency-graph analysis
  llm/          Everything that touches the provider: client, structured call, retry, log, cache
  steps/        One folder per pipeline step, each with the same set of files
  pipeline/     The only place that knows the order of the steps; the 7 → 5–6 loop; answers and assumptions
  store/        Where runs and accounts live: RunStore and UserStore on PostgreSQL, and in memory for tests
  server/       HTTP API for the UI (Hono): accounts and sessions, per-user access, run-case in a child process
  cli/          Entry points: run-case, render, style, db, user
web/          UI (Vite + React + Tailwind CSS v4), one folder per screen
cases/        Inputs, gold fixtures and reference models per case
knowledge/    Read-only data of stage 4.6: book stars, Model A, practice cases and guidelines, compatibility v4,
              expert parameters, and the report §5 worked example with the reference engine's numbers
eval/         Measurement scripts
docs/         report.pdf (the design), adr/ (architecture decisions, one page each) and
              style-selection-formulas.md (the 4.6 formulas explained)
tools/        plantuml.jar (downloaded, not committed)
```

Import direction is enforced by convention and review:

```text
contracts ← core ← llm ← steps ← pipeline ← server, cli
                              store ←──────┘
```

Steps never import each other or the store; only `pipeline/` imports steps. `web/` talks to `server/` over HTTP
only; inside `web/src`, screens never import each other (shared parts live in `records/`, `layout/` or `ui/`).

## Developer guide

<details>
<summary><b>The files of a step</b></summary>

| File | Single responsibility |
|---|---|
| `contract.ts` | The schema the LLM must return (small, flat) and the output schema after code adds IDs |
| `prompt.ts` | Builds the messages from the input. Text only, no checks |
| `normalize.ts` | Tolerant fixes before validation: case, whitespace, defaults |
| `rules.ts` | Reference and meaning checks that produce findings. Every rule has an ID `STEP<n>-...` |
| `step.ts` | Pure function `(input) → { output, findings }` wiring the files above |
| `step.test.ts` | Tests without the LLM, on `cases/*/gold` |
| `step.live.test.ts` | Calls the real LLM for this step only, with the previous step's gold as input |

Steps without an LLM (0, 8, 9, 12, 13) have no `prompt.ts`, and only 13 has a `normalize.ts` (its reference checks). `8-render` uses `contracts/model.ts` and adds
`generate.ts` (model → PlantUML, pure) and `render.ts` (the only file that shells out to `plantuml.jar`).
`12-style` adds `knowledge.ts` (reads `knowledge/style-selection/`), `evidence.ts` (Beta pooling of the evidence per
style and characteristic), `rank.ts` (S1 gate, S2 book filter, L1, L2, bundles) and `combine.ts`
(style combinations per level, from distributed down to atomic; ADR 0011).
`13-integration` (no LLM) adds `knowledge.ts` (style features and pair checks), `connectors.ts` (quanta, connectors,
scenario checks), one file per check family (`reflexion.ts`, `mismatch.ts`, `quality.ts`), `review.ts` (resolutions, decision) and
`diagram.ts` (the system architecture PlantUML, one package per quantum).

`14-deployment` keeps its rule IDs in `rules.ts` and adds `derive.ts` (facts + 4.7 → model), `check.ts` (the three
check tiers), `generate.ts` (model → nested-node PlantUML and the SVG check) and `fixtures.ts` (test inputs).

</details>

<details>
<summary><b>What a run leaves behind</b></summary>

Runs are stored in PostgreSQL ([ADR 0002](docs/adr/0002-runs-in-postgresql.md)): table `runs` (one row per run with
its `summary` and `owner_id`) and table `artefacts` (one row per file, keyed by case, run and path). Accounts live in
`users`, `sessions` and `case_owners` ([ADR 0004](docs/adr/0004-accounts-and-per-user-data.md)). A step only writes files into
the directory it is given; the pipeline stores them after every step under the same path.

```text
<run>
  2-workflows/
    input.json           what the step received
    request.json         the prompt and schema sent
    raw.json             what the LLM returned, verbatim (earlier attempts kept as raw.attempt-<n>.json)
    attempts.jsonl       one line per HTTP call: status, ms, tokens, error (LLM-... rule ID)
    normalized.json      after normalize
    output.json          records with IDs
    findings.json        violations by rule ID
  model.json             final component model, with openQuestions (and assumedAnswer where one was used)
  diagram.puml, diagram.svg
  answers.json           answers the Solution Architect picked or typed in the UI
  9-review/reviews.json  accept/reject decisions, append-only
  11-quantum/rev-<n>/    stage 4.5 on an accepted revision: proposal.json, rounds.json (feedback history),
                         round-<r>/{review,problem,analysis,options,guard}.json, round-<r>/partitions/ and
                         round-<r>/count/ (the LLM calls' own artefacts), selection.json
```

- **Read a step's artefacts in the order above — the first wrong one tells you where to fix.**
- Steps 5–7 run in a loop, so each pass lives under `<step>/rev-<n>/`. Steps that call the LLM several times use one
  sub-folder per call (`2-workflows/operations-1/`, …).
- From the UI a run has two phases with the same run ID: `clarify` (steps 0–1, then wait for answers) and `build`
  (steps 0 and 2–8 with those answers).
- Open an artefact at `/api/cases/<case>/runs/<run>/files/<path>`, or with
  `psql dacn -Atc "select json from artefacts where run_id='<run>' and path='2-workflows/output.json'"`.

</details>

<details>
<summary><b>Where to fix what</b></summary>

| You see | First wrong artefact | Fix in |
|---|---|---|
| A valid input is rejected, or the reverse | (no run yet) | `steps/0-input/rules.ts` |
| The LLM returns missing or wrong content | `raw.json` | `steps/<n>/prompt.ts`; if it repeats, fewer fields in `contract.ts` |
| The LLM got it right but a record was dropped | `normalized.json` | `steps/<n>/normalize.ts` |
| A finding is wrong or missing | `findings.json` | `steps/<n>/rules.ts`, by rule ID |
| Duplicate IDs, wrong references | `output.json` | `core/` |
| A patch applied wrongly | `model.json` | `core/` |
| Model right, PlantUML wrong | `diagram.puml` | `steps/8-render/generate.ts` |
| PlantUML right, SVG wrong | `diagram.svg` | `steps/8-render/render.ts` |
| Steps in the wrong order or phase | `runs.summary` | `pipeline/run.ts`; the loop: `pipeline/refine.ts` |
| Timeouts, retries, provider errors | `request.json`, `attempts.jsonl` | `llm/`; a setting of `.env` that is not picked up: `core/env.ts` |
| Missing options, or the wrong question assumed | `1-clarify/output.json`, then `model.json` | `steps/1-clarify/`; which questions are assumed: `pipeline/answers.ts` |
| Review blocked or recorded wrongly | `9-review/<time>/findings.json` | `steps/9-review/rules.ts` |
| An open issue at the review has no text, or the wrong one | `openIssues` of `/api/cases/<case>/runs/<run>`, then `5-interactions/rev-<n>/output.json` | `pipeline/open-issues.ts` |
| A style score differs from the report's engine | `out/style/<system>/output.json` (`l1[].contributions`) | data or parameter: `knowledge/style-selection/`; pooling: `steps/12-style/evidence.ts`; gate, L1, L2, bundle: `steps/12-style/rank.ts`; combination plans: `steps/12-style/combine.ts` |
| Weights, review cards or the decision wrong | `out/style/<system>/output.json`, `findings.json` | `steps/12-style/step.ts`, by `STEP12-` rule ID |
| Stage 4.5 proposal wrong (an edge, store or label missing, a wrong mode or ISO characteristic) | `11-quantum/rev-<n>/proposal.json`, then `round-<r>/review.json` | `pipeline/quantum-proposal.ts` (from the run's artefacts, the ISO/IEC 25010 table, applying a review) |
| Stage 4.5 round refused, or options, guard or selection wrong | `/api/cases/<case>/runs/<run>/quantum`, then `round-<r>/problem.json`, `analysis.json`, `options.json`, `guard.json` | rounds, LLM calls, selection: `pipeline/quantum-run.ts`; problem clean-up: `steps/11-quantum/normalize.ts`; solver: `steps/11-quantum/solver.ts`; count options: `steps/11-quantum/count.ts`; guard and recheck: `steps/11-quantum/guard.ts` |
| Stage 4.5 screen wrong or refusing | `/api/cases/<case>/runs/<run>/quantum` | wrong response: `pipeline/quantum-run.ts`, `pipeline/quantum-proposal.ts`; right response: `web/src/screens/11-quantum/` (the track's 4.5 stations: `web/src/pipeline/quantum.ts`) |
| Stage 4.6 refuses a run's 4.5 selection, or takes the wrong quanta, modes or stores | `11-quantum/rev-<n>/selection.json`, the selection round's `problem.json` | `pipeline/style-profile.ts`; STALE: `pipeline/quantum-run.ts` `confirmedQuantum` |
| Stage 4.6 screen wrong or refusing | `/api/cases/<case>/runs/<run>/style`, the run's `12-style/rev-<n>/` artefacts | wrong response: `pipeline/style-run.ts`, `pipeline/style-profile.ts`; right response: `web/src/screens/12-style/` |
| Stage 4.7 connector, obligation or finding wrong | `13-integration/rev-<n>/input.json`, then `output.json`, `findings.json` | input from the run: `pipeline/integration-run.ts` `assembleInput`; quanta, connectors, scenario checks: `steps/13-integration/connectors.ts`; findings by family: `reflexion.ts`, `mismatch.ts`, `quality.ts` (by `STEP13-` rule ID); `system.puml`: `diagram.ts` |
| Stage 4.7 screen wrong, refusing or STALE | `/api/cases/<case>/runs/<run>/integration`, `resolutions.json`, `decisions.json` | wrong response: `pipeline/integration-run.ts`, `steps/13-integration/review.ts`; right response: `web/src/screens/13-integration/` |
| Stage 4.8 facts wrong (missing, wrong kind or target, an invented product) | `14-deployment/rev-<n>/facts/<stamp>/raw.json`, then `normalized.json` | prompt: `steps/14-deployment/prompt.ts`; normalize: `steps/14-deployment/normalize.ts`; input gathered from the run: `pipeline/deployment-input.ts` |
| Stage 4.8 nodes, placement, paths or a `STEP14-` finding wrong | `14-deployment/rev-<n>/model.json`, `findings.json` | derivation: `steps/14-deployment/derive.ts`; checks: `steps/14-deployment/check.ts`; drawing and SVG check: `steps/14-deployment/generate.ts` |
| Stage 4.8 refused, STALE, or its screen wrong | `/api/cases/<case>/runs/<run>/deployment` | wrong response: `pipeline/deployment-run.ts`; right response: `web/src/screens/14-deployment/` |
| A step ran but its artefacts are not in the database | table `artefacts` | `store/scratch.ts`, then `store/pg-run-store.ts` |
| Run history missing or wrong columns | `/api/cases/<case>/history` | `server/run-view.ts`, then `web/src/screens/history/` |
| Sign-in, sign-up or session answers 401 / 403 / 429 unexpectedly | the `/api/auth/...` response | `server/auth-routes.ts`, `server/guard.ts` (session, CSRF), `server/session.ts`, `server/rate-limit.ts` |
| GitHub sign-in fails | redirect to `#/login?error=github`, server log | `server/github.ts` |
| A user sees another user's case or run, or not their own | `/api/cases`, `case_owners`, `runs.owner_id` | `server/app.ts`, `store/pg-run-store.ts`, `store/pg-user-store.ts` |
| A screen shows something wrong | the `/api/...` response in the Network tab | wrong response: `server/`; right response: `web/src/screens/<screen>/` |

Rule IDs starting with `STEP<n>-` lead to exactly one `steps/<n>-*/rules.ts`. Rule IDs starting with `LLM-` come
from the wrapper (`src/llm/rules.ts`): `LLM-BUDGET`, `LLM-HTTP-ERROR` (429 and 5xx are retried; 429 waits 20 s, then
40 s), `LLM-NETWORK-ERROR`, `LLM-BAD-RESPONSE`, `LLM-TIMEOUT`, `LLM-NOT-JSON`, `LLM-NOT-OBJECT`, `LLM-TRUNCATED`,
`LLM-DUPLICATE-KEY`, `LLM-FENCED-JSON`.

</details>

<details>
<summary><b>Case files</b></summary>

| File | What it is |
|---|---|
| `input.json` | Structured Solution Architect requirements. Never edited by hand once it exists |
| `answers.json` | Questions the Solution Architect has answered: `{ note, answers: [{ question, requirementIds, answer }] }` |
| `source.json` | Origin and conversion rules, for a case taken from elsewhere |
| `gold/<step>.json` | Hand-written expected output of that step (`{ note, output }`); the input of the next step's tests |
| `gold/<step>.expect.json` | What the live test of that step checks |
| `gold/1-clarify.json` | Expectations for step 1, not a sample output: `mustRaise`, `alreadyInInput`, `thresholds` |
| `gold/model.json` | Hand-written component model: the expected output of steps 3–7 and the input of step 8 |
| `reference/` | A model converted from an external source, same contract as gold — for comparison, not an answer |

`cases/mama-crm/gold/2…6-*.json` are recorded real outputs, used only as inputs for the next step's tests.

</details>

### Commands

```bash
pnpm test             # unit and integration tests; no LLM, no database
pnpm test:live        # *.live.test.ts only; calls the real LLM (needs .env); artefacts in out/live/
pnpm typecheck
pnpm ui               # build web/ and serve UI + API at http://127.0.0.1:8787
pnpm server           # API only; for UI development also run `pnpm web` (Vite on :5173, proxies /api)
pnpm db init          # create the database of DATABASE_URL (default postgres://localhost:5432/dacn) and its tables
pnpm user add <email> [--name <name>] [--password-stdin]   # create an account from the command line
pnpm user list
pnpm user claim <email>                                     # give every run without an owner to this account
pnpm run-case <case> [--fresh] [--phase all|clarify|build] [--run <id>] [--answers <file>]
pnpm render <case> [gold|reference]   # step 8 only, on cases/<case>/<gold|reference>/model.json
pnpm eval:stability <case> [--runs a,b] [--last N] [--model name]
```

**LLM provider.** Any OpenAI-compatible chat-completions endpoint with strict `json_schema` response format works;
the project was developed with Kimi K3 and Claude Opus 5.5. Successful responses are cached in `.cache/llm/` under a
hash of model, messages, schema, parameters and sample. Requests send no `temperature`, `top_p` or `seed`: the Claude
endpoint rejects the first two and ignores the third (measured 2026-11-29, noted in `src/llm/config.ts`), so cache
replay is how a run is made repeatable.

## Scope and limitations

- Implemented: report stages 4.2–4.3, from requirements to a reviewed initial component diagram, and the style
  selection engine of 4.6, on a hand-written quantum profile or on one built from a run (`pnpm style --run`).
  4.4 (advisory LLM review), 4.5 (quantum identification: round review, candidates, guarded selection) and
  4.6 (style recommendation, review cards and decision, on a run's accepted revision), 4.7 (integration in code:
  connectors, obligations, three check families, per-finding resolution and decision) and 4.8 (deployment facts,
  derived deployment model, placement edits and decision) run as unreleased previews. 4.8 never lets the LLM choose
  placement; with no fact separating them, every artifact shares one node of unstated kind. 4.6 also runs from the command line. Its profile
  takes the quanta of the confirmed 4.5 selection (only while it is CURRENT), step 6's needs per quantum with equal
  weights (stage 4.5 has no reviewed weights w_q,c yet, ADR 0009), and the edge modes and confirmed stores of that
  round's reviewed problem (ADR 0005, ADR 0006). Step 6 qualities such as security or data_integrity are not in the style
  vocabulary; 4.6 reports them as `STEP12-UNKNOWN-CHARACTERISTIC`.
- Clarification blocks downstream work by batch of questions rather than by scope; resume works per step, not per
  record; review accepts or rejects a whole revision with a comment rather than conditionally.
- LLM judgement on ambiguous items varies between runs; results are reported with their stability, and the platform
  is a decision-support tool: a person reviews every model.
- The arc42-derived cases describe public systems an LLM may have seen during training; their reference
  architectures are comparison points, not ground truth.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for the setup, the conventions that keep a
step's failure in one folder, and how to propose a change to a prompt or contract.

## License

The code is released under the [MIT License](LICENSE).

The `mama-crm` and `biking2` case data are derived from the [arc42 examples](https://github.com/arc42/examples.arc42.org-site)
(Gernot Starke and contributors) and remain under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/);
their origin and conversion rules are recorded in each case's `source.json`. PlantUML is downloaded separately and
keeps its own license.

## Acknowledgements

- Ho Chi Minh City University of Technology (HCMUT), where this work was carried out as a capstone project; the
  design is in [`docs/report.pdf`](docs/report.pdf).
- [arc42](https://arc42.org) and the authors of its examples, for the public systems behind two of the cases.
- [PlantUML](https://plantuml.com) and [Graphviz](https://graphviz.org) for rendering.
