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

> **Status.** Stages 4.2 to 4.8 of the design are implemented and open in the UI, each once the stage it builds on has
> its result: 4.2 requirement analysis and clarification, 4.3 the initial component model, 4.4 an advisory LLM review and
> the reviewer's decision or changes, 4.5 quantum identification (reviewed rounds, candidates, a confirmed selection),
> 4.6 style recommendation, 4.7 system-wide integration (connectors between quanta, checks in code) and 4.8 the deployment
> model (one facts call and code; [ADR 0007](docs/adr/0007-integration-and-deployment-stages.md)). The knowledge retrieval
> of 4.4 is not implemented. What has been measured, and what has not, is in [Evaluation](#evaluation).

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
  ([ADR 0003](docs/adr/0003-question-options-and-assumed-answers.md)). Questions the component model needs come first,
  those needed only later after them.
- **Start without knowing the schema.** A form, a dropped or pasted JSON file, or an existing case: the form gives the
  ids and writes every blank field as not given (`null` or `[]`), a template can be downloaded, and what a pasted input
  leaves out is recorded as not given only when the user asks for it.
- **Small, checked LLM calls.** Each step makes a few small structured-output calls (strict JSON Schema generated
  from Zod). Bad records are isolated with a finding; the rest of the response is kept.
- **Patch, don't regenerate.** Restructuring proposes patch operations (split, merge, move, update) on the current
  model; at most three passes of restructure → re-analysis, each stored as an immutable revision.
- **Review per revision.** Accept a revision, or change it into the next one: by hand in the model editor, or with a
  comment that the platform carries out ([ADR 0023](docs/adr/0023-the-reviewer-can-change-the-model.md)). Earlier
  revisions, their decisions and their drawings stay.
- **Reproducible.** Runs replay cached LLM responses by default, so the same input and answers give the same model;
  `--fresh` calls the LLM again. Every request, raw response and finding is stored with the run.
- **Accounts.** Sign up with email and password or with GitHub; each user sees only their own cases and runs,
  and the five shipped cases are shared examples ([ADR 0004](docs/adr/0004-accounts-and-per-user-data.md)). On a public
  server new accounts can need an invitation code, and the runs of a day can be limited
  ([ADR 0022](docs/adr/0022-invitation-code-and-daily-limits.md)).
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
  S7 -->|"new revision<br/>(≤ 3 passes)"| S5
  S7 --> S8[8 · Render<br/>PlantUML → SVG]
  S8 --> S9[9 · Review<br/>accept / change]
  S9 -->|"comment: one<br/>more pass"| S7
  S9 -->|"edits by hand:<br/>next revision"| S8
```

| Step | What it does | LLM | Report |
|---|---|:---:|---|
| `0-input` | Validates the requirements JSON (schema and program checks) | – | 3.2 |
| `1-clarify` | Finds gaps and conflicts; one question per decision, three options, one recommended; what the component model needs is numbered first | ✓ | 4.2 |
| `2-workflows` | Business operations (actors, data read/written, rules) and light workflows | ✓ | 4.3.2 |
| `3-components` | Groups operations into initial logical components; states responsibilities | ✓ | 4.3.2 |
| `4-mapping` | Maps every requirement and acceptance criterion to components | ✓ | 4.3.3 |
| `5-interactions` | Dependencies between components, each with its mode, and scenario walkthroughs; code reports cycles, hubs and components much larger than the others ([ADR 0016](docs/adr/0016-shared-rules-actors-and-actions-in-quality-requirements.md)) | ✓ | 4.3.4 |
| `6-characteristics` | Quality needs per operation; boundary proposals only when needs differ | ✓ | 4.3.5 |
| `7-restructure` | Patch operations on the model; a merge keeps every obligation ([ADR 0013](docs/adr/0013-merged-responsibilities-keep-every-obligation.md)); a dependency cycle is an issue it must answer ([ADR 0015](docs/adr/0015-dependency-cycles-are-issues.md)); loops back to 5–6 at most three times; a comment of the reviewer is the only issue of one extra pass ([ADR 0023](docs/adr/0023-the-reviewer-can-change-the-model.md)) | ✓ | 4.3.5 |
| `8-render` | Model → PlantUML → SVG; checks the drawing against the model | – | 4.3.6 |
| `9-review` | Accept or reject a revision, appended per revision; or change it into the next one: a list of edits applied by code, or a comment that step 7 carries out ([ADR 0023](docs/adr/0023-the-reviewer-can-change-the-model.md)) | – | 4.3.6 |
| `11-quantum` | Groups the accepted revision's components into quanta: reviewed rounds, five-axis solver, LLM partitions and quantum count, guard, confirmed selection ([ADR 0006](docs/adr/0006-quantum-stage-in-repo.md)); says which labels the number of quanta rests on ([ADR 0017](docs/adr/0017-the-count-says-which-label-decides-it.md)); a need on the whole system counts for every component ([ADR 0019](docs/adr/0019-needs-on-the-whole-system.md)) | ✓ | 4.5 |
| `12-style` | From the 4.5 hand-off (quanta with weights w_q,c): top 3 system styles (L1), one style per quantum (L2) each, ranked bundles, review cards, decision ([ADR 0009](docs/adr/0009-style-weights-from-quantum-handoff.md)), which may be to go on without a style ([ADR 0014](docs/adr/0014-going-on-without-a-style.md)); with one quantum only the monolithic styles are ranked unless the architect gives a reason, and when sources rate the style ranked first on less than half of the weight the result is `NOT_ENOUGH_EVIDENCE`, a ranking without a recommendation ([ADR 0021](docs/adr/0021-one-quantum-and-thin-evidence-in-4-6.md)) | – | 4.6 |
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
On Linux also the font Liberation Sans (`apt install fonts-liberation`), which has the widths of Arial that the diagrams
are laid out for.

```bash
git clone https://github.com/XuanSang2005/DACN_new.git && cd DACN_new
pnpm install
cp .env.example .env          # set LLM_BASE_URL, LLM_API_KEY, LLM_MODEL (any OpenAI-compatible endpoint)
curl -fsSL -o tools/plantuml.jar \
  https://repo1.maven.org/maven2/net/sourceforge/plantuml/plantuml/1.2026.10/plantuml-1.2026.10.jar
pnpm db init                  # creates the database in DATABASE_URL and its tables
pnpm ui                       # builds the UI and serves it with the API at http://127.0.0.1:8787
```

Open the address, create an account on the sign-up page and start a run on one of the example cases, or fill in the form
with your own requirements.

<p align="center"><img src="docs/images/landing.png" alt="The landing page drawn as an engineering sheet: the biking2 component model across a framed drawing, the headline Requirements in, Architecture out as a section line, and a title block with Drawn LLM, Checked Code, Approved You and the sign-up button" width="800"></p>

<details>
<summary><b>Optional: sign in with GitHub</b></summary>

Register an OAuth App at <https://github.com/settings/developers> with the callback URL
`http://127.0.0.1:8787/api/auth/github/callback` (or `<APP_URL>/api/auth/github/callback` when the app is served
elsewhere), then set `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and, if needed, `APP_URL` in `.env`. The
"Continue with GitHub" button appears once both are set.

</details>

<details>
<summary><b>Optional: a server that others can reach</b></summary>

Every account starts runs with your LLM key. Set `SIGNUP_CODE` so that a new account needs an invitation code, by email and
with GitHub (accounts that exist sign in as before), and `MAX_RUNS_PER_DAY` and `MAX_RUNS_PER_DAY_TOTAL` to limit the runs in
24 hours, per user and for the whole server. A run counts when it is started, and for 24 hours that covers one build and 20
model calls of stages 4.4, 4.5 and 4.8 (a revision from a comment is five of them); what goes beyond, or is asked of a run on a
later day, counts as one more run. Empty values leave the server open. They are read when the server starts
([ADR 0022](docs/adr/0022-invitation-code-and-daily-limits.md)).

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
pnpm run-case clinic --phase clarify       # steps 0–1 only; to answer in the UI, give the run to your account first:
pnpm user claim you@example.org            #   every run without an owner is then yours
```

Five cases ship with the repo: `clinic` (5 requirements, Vietnamese, hand-written gold fixtures for every step) and four
converted from public architecture documentation, each with its reference architecture for comparison: `mama-crm` (51
requirements), `biking2` (34) and `nfdi4earth` (19) from the [arc42 examples](https://github.com/arc42/examples.arc42.org-site),
and `heldenhelfer` (54) from [its own repository](https://gitlab.opencode.de/wuerzburg/heldenhelfer). The last two were added on
2026-12-29 for stages 4.5 to 4.8: the reference deployment of `nfdi4earth` has seven deployable units and that of
`heldenhelfer` five, where the other cases have one. They have no gold fixture yet, and no run.

Stage 4.6 (architecture style selection) runs on the stage 4.5 hand-off — quanta with their characteristics and
reviewed weights w_q,c, the edges, stores and local-transaction must-links between them — without an LLM. It derives
no weight of its own (the system weights are the mean of the quanta's) and has no structural-fit term, since stage 4.5
already grouped the components on that structure:

```bash
pnpm style knowledge/style-selection/worked-example/quanta.json                    # report §5, 4 quanta
pnpm style <quanta.json> --review <answers.json> --decide <decision.json>          # L2-V answers, then approve
pnpm style --run clinic/<run id>                                                   # profile from a run and its confirmed 4.5 selection
pnpm style --run clinic/<run id> --groups '[["C1","C4"],["C2"],["C3"]]'             # quanta by hand, before a selection exists
pnpm style --run clinic/<run id> --distributed "<reason>"                          # one quantum: rank the distributed styles too (ADR 0021)
```

It writes `input.json`, `output.json` (weights, L1 ranking, bundles, review cards, diagnostics), `findings.json`
and an append-only `decisions.json` to `out/style/<system id>/`. Each decision records the hash of the
recommendation it was made on, and that recommendation, with its input and review answers, is kept in
`recommendations/<hash>.json`, so a later run does not lose it. [`docs/style-selection-formulas.md`](docs/style-selection-formulas.md)
explains every number it prints, in plain words, on the worked example.

> **Graphviz** (`brew install graphviz`) gives step 8 the `dot` layout. Without it step 8 falls back to `smetana`,
> draws dashed arrows instead of ball-and-socket connectors and records the finding `STEP8-LAYOUT-FALLBACK`. `pnpm test` needs neither a database nor an LLM.

> **Stage 4.4 and 4.5 settings.** The advisory LLM review (4.4) and the LLM calls of 4.5 (partitions, quantum count and,
> on request, user interfaces) use the same `LLM_*` settings. With Ollama or another local server, set `LLM_CONTEXT_TOKENS` to the server's
> context window (default 16384) and start Ollama with `OLLAMA_CONTEXT_LENGTH` at least as large; a cloud provider
> needs neither (the review assumes 128000 tokens unless `LLM_CONTEXT_TOKENS` says otherwise). Stage 4.5 needs
> nothing else: it runs in this repository, without Quantum Studio or Python.

## Evaluation

A benchmark on `biking2` — at that time a case none of the prompts were tuned on; since 2026-12-27 its runs have been
read to find defects — compared three runs of the previous version with three runs of the version that followed it.
The Solution Architect answered nothing, so every model rests partly on assumptions. Two independent LLM judges graded
the six final models blind, against the requirements and the published reference architecture.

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

**Whole pipeline, 4.2 → 4.8, three models (2026-12-27).** Each of the three cases shipped then (`clinic`, `mama-crm`, `biking2`) ran three times with each of Claude Opus 5.5
(`claude-opus-5-5`), Sonnet 5.6 (`claude-sonnet-5-6`) and Opus 5.6 (`claude-opus-5-6`): 27 runs on one version of the code
(before the fixes listed below), through the OpenAI-compatible endpoint, every LLM call fresh. The requests asked for reasoning `low`, but
[that endpoint ignores `reasoning_effort`](https://platform.claude.com/docs/en/cli-sdks-libraries/libraries/openai-sdk), so each model ran at
its default effort, `medium`. `clinic` has its `answers.json` (one Solution Architect answer); `mama-crm` and `biking2` have none, so their models rest on the recommended options as assumptions.
**The reviewer decisions of 4.4–4.8 were made by a script** (`eval/pipeline-carry.ts`), recorded as "evaluation script", not
by a Solution Architect: accept the final revision, take the 4.5 suggestion unchanged and confirm the preferred option,
answer every required 4.6 card `fits_naturally` and approve the top bundle, keep 4.7 warnings outstanding, approve 4.8
without reviewing its facts. No stage refused and no call failed or was retried.

Values are run 1 · run 2 · run 3 unless the row says otherwise. Cost is tokens at the list price of 2026-12-27 (USD per
million input / output tokens: Opus 4 / 20, Sonnet 2 / 10).

| `clinic` | Opus 5.5 | Sonnet 5.6 | Opus 5.6 |
|---|:---:|:---:|:---:|
| 4.2 questions to the Solution Architect | 7 · 6 · 7 | 8 · 8 · 8 | 9 · 11 · 10 |
| Components, without external systems | 4 · 4 · 4 | 4 · 4 · 3 | 3 · 3 · 3 |
| Relationships | 5 · 3 · 3 | 3 · 3 · 3 | 3 · 3 · 3 |
| Relationships without a source requirement | 0 · 0 · 0 | 0 · 0 · 0 | 0 · 0 · 0 |
| Requirements mapped to a component, % | 60 · 60 · 60 | 60 · 60 · 60 | 60 · 60 · 60 |
| Issues open when the loop stopped | 0 · 0 · 0 | 0 · 0 · 0 | 0 · 2 · 0 |
| Loop stopped by the pass limit, runs | 0/3 | 0/3 | 1/3 |
| Grouping of functional requirements, mean Rand index | 1.00 | 1.00 | 1.00 |
| 4.5 confirmed quanta | 1 · 1 · 1 | 1 · 1 · 1 | 1 · 1 · 1 |
| 4.6 top L1 style | layered · event_driven · layered | layered · layered · layered | layered · layered · layered |
| 4.8 nodes | 1 · 1 · 1 | 1 · 1 · 1 | 1 · 1 · 1 |
| Tokens per run, mean | 182k | 155k | 183k |
| LLM seconds per run, mean | 288 | 203 | 251 |
| Cost per run at list price, mean | $1.25 | $0.57 | $1.28 |

| `biking2` | Opus 5.5 | Sonnet 5.6 | Opus 5.6 |
|---|:---:|:---:|:---:|
| 4.2 questions to the Solution Architect | 9 · 9 · 8 | 13 · 13 · 14 | 27 · 21 · 18 |
| Components, without external systems | 4 · 5 · 4 | 5 · 4 · 4 | 7 · 5 · 7 |
| Relationships | 2 · 2 · 3 | 7 · 4 · 3 | 16 · 7 · 13 |
| Relationships without a source requirement | 0 · 0 · 0 | 0 · 0 · 0 | 0 · 0 · 0 |
| Requirements mapped to a component, % | 41 · 41 · 44 | 44 · 41 · 41 | 44 · 44 · 44 |
| Issues open when the loop stopped | 3 · 3 · 2 | 1 · 0 · 0 | 0 · 0 · 2 |
| Loop stopped by the pass limit, runs | 3/3 | 1/3 | 1/3 |
| Grouping of functional requirements, mean Rand index | 1.00 | 1.00 | 0.46 |
| 4.5 confirmed quanta | 2 · 3 · 1 | 1 · 2 · 3 | 1 · 1 · 1 |
| 4.6 top L1 style | microservices · microservices · layered | event_driven · event_driven · event_driven | event_driven · event_driven · event_driven |
| 4.8 nodes | 6 · 7 · 5 | 4 · 6 · 6 | 7 · 7 · 8 |
| Tokens per run, mean | 264k | 283k | 329k |
| LLM seconds per run, mean | 387 | 358 | 452 |
| Cost per run at list price, mean | $1.73 | $1.02 | $2.26 |

| `mama-crm` | Opus 5.5 | Sonnet 5.6 | Opus 5.6 |
|---|:---:|:---:|:---:|
| 4.2 questions to the Solution Architect | 9 · 7 · 11 | 12 · 12 · 12 | 18 · 13 · 18 |
| Components, without external systems | 9 · 10 · 11 | 10 · 10 · 9 | 10 · 12 · 12 |
| Relationships | 32 · 36 · 40 | 39 · 47 · 30 | 34 · 49 · 47 |
| Relationships without a source requirement | 0 · 0 · 0 | 0 · 0 · 0 | 0 · 0 · 0 |
| Requirements mapped to a component, % | 76 · 78 · 78 | 71 · 75 · 73 | 75 · 75 · 75 |
| Issues open when the loop stopped | 10 · 2 · 0 | 2 · 9 · 6 | 7 · 5 · 8 |
| Loop stopped by the pass limit, runs | 2/3 | 3/3 | 3/3 |
| Grouping of functional requirements, mean Rand index | 0.79 | 0.71 | 0.83 |
| 4.5 confirmed quanta | 1 · 1 · 1 | 1 · 1 · 1 | 1 · 1 · 1 |
| 4.6 top L1 style | event_driven · event_driven · event_driven | event_driven · event_driven · event_driven | event_driven · event_driven · event_driven |
| 4.8 nodes | 4 · 4 · 4 | 4 · 4 · 4 | 4 · 5 · 4 |
| Tokens per run, mean | 511k | 530k | 582k |
| LLM seconds per run, mean | 738 | 669 | 786 |
| Cost per run at list price, mean | $3.43 | $1.93 | $4.00 |

What the runs show:

- No model is best on every row. Opus 5.5 asks the fewest questions, Sonnet 5.6 costs about 55 % of Opus 5.5, and Opus 5.6
  asks the most and costs the most.
- Three runs per cell show the spread, not a significant difference between models.
- The number of quanta of `biking2` changes between runs of the same model (1–3). Its components have almost no
  dependencies on each other, so one quality label of step 6 on one component decides the split. Do not report the 4.5
  result of this case from a single run.
- The first two styles of 4.6 are less than 0.01 apart in 22 of the 27 runs, and every run carries `LOW_EVIDENCE` warnings:
  read the top style as a near tie, not as a validated recommendation. What 4.6 says of the same runs since 2026-12-29 is
  below.
- 14 of the 27 runs stopped at the pass limit of the restructure loop, 13 of them on `biking2` and `mama-crm`.
- The low Rand index of Opus 5.6 on `biking2` comes partly from an access-control component whose responsibilities cite most
  functional requirements, which counts those requirements as grouped together.

Run ids: `cmp-opus55-<case>-r1..r3`, `cmp-opus56-<case>-r1..r3`, `sonnet56-<case>-2026-12-27` (Sonnet run 1) and
`cmp-sonnet56-<case>-r2..r3`. The Opus 5.5 runs of 2026-12-05 (`eval-<case>-2026-12-05`) used an earlier version of the code
and are not comparable with this table.

Not measured here: seeded-gap recall; question precision (the `clinic` gold only checks that the who-may-cancel gap is raised,
which all nine runs do, and that the given peak load is not asked again); agreement of the 4.8 model with the Architecture KB
reference; the advisory LLM review of 4.4; an independent quality score of these 27 models. `mama-crm` and `biking2` have no
acceptance criteria, so their coverage is given per requirement.

**Ready to run, not measured yet.** `pnpm eval:baseline <case> --samples 3 --run cmp-a-<case>` gives the same input to one
structured call instead of the pipeline and stores each answer as a run that `eval/judge.ts` and `eval/compare.ts` read; its id
must not say what it is, because the judge sees it. `pnpm eval:seeded-gap <case>` takes one stated fact at a time out of a copy of
the input and runs step 1 on it and on the unchanged input; `--score` counts the recall from the label files.
`pnpm eval:human-check export --graders <name>,<name>` writes one offline page per person with the units the LLM judge listed for
review and a random sample of the others; `summary <answers.json> …` gives agreement and Cohen's kappa per criterion.

```bash
pnpm run-case <case> --run <id>                         # 4.2–4.3
pnpm tsx eval/pipeline-carry.ts <case> <id>              # 4.4–4.8 with scripted decisions (eval/carry.json in the run)
pnpm tsx eval/compare.ts <case> "<label>=<id>,<id>,…" …  # the tables above, one column per label; also out/eval/compare/
pnpm tsx eval/pipeline-report.ts <case>/<id> …           # every measure of single runs, also out/eval/pipeline/
```

**What was fixed after these runs.** The 30 runs of that day (the 27 above and three on an intermediate version) were read
record by record, and the defects found were fixed on the same day (ADR 0003 and 0015 to 0019). Those that change what
the tables show:

- step 1 assumed answers that no requirement supports, such as an assignment of campaigns to administrators in all ten
  `mama-crm` runs; steps 2–4 lost a business action or an interface named in a quality requirement;
- a recheck after a restructure pass judged every scenario and concern again, so new issues appeared in each pass;
- a need on the whole system reached no component in 4.5 and so no quantum in 4.6;
- the scripted reviewer answered every style card `fits_naturally`, also where the compatibility table says it is risky, and
  left the shared stores of 4.5 unconfirmed; it now sends what the screens send by default and what the table says;
- examples in some prompts repeated requirements of the three cases; they now come from another domain.

Replayed offline with the stored LLM answers, stages 4.5 to 4.8 give the same number of quanta in 25 of the 27 runs (two
`biking2` runs go from 3 to 2) and the same top style in 24 (the three `biking2` runs of Opus 5.5 change). What the new
prompts of steps 1 to 7 do on a live model is below.

**Stage 4.6 computed again (2026-12-29).** With one quantum 4.6 now ranks the styles that run as one unit, and it says so when
sources rate its first style on less than half of the weight ([ADR 0021](docs/adr/0021-one-quantum-and-thin-evidence-in-4-6.md));
the same day 41 published ratings were added, most of them for security, data integrity and interoperability. Computed again on
the 30 stored runs:

| | Stored | 2026-12-29 |
|---|:---:|:---:|
| Runs with one quantum whose first style is a distributed one | 15 of 25 | 0 of 25 |
| Runs whose first two bundles are less than 0.01 apart | 24 of 30 | 0 of 30 |
| Weight on which sources rate the first style, median | 33 % | 75 % |
| `NOT_ENOUGH_EVIDENCE` | – | 0 of 30 (21 without the new ratings) |

With one quantum the first style is now layered on nine of the ten `clinic` runs and microkernel on the other runs. Its lead is
still small (0.01 to 0.10), and its score is 0.52 to 0.62 where 0.5 is neutral: a shortlist, not a proof.

**The current version on a live model (2026-12-29).** One run per case with Claude Sonnet 5.6, every LLM call fresh, the reviewer
decisions made by the script. 74 calls, none failed or was retried, and no stage refused. "Before" is the three Sonnet 5.6 runs of
the tables above, with the 4.6 of that day. Two things these runs showed were corrected afterwards, as said below the table.

| Claude Sonnet 5.6 | `clinic` before | `clinic` now | `biking2` before | `biking2` now | `mama-crm` before | `mama-crm` now |
|---|:---:|:---:|:---:|:---:|:---:|:---:|
| 4.2 questions to the Solution Architect | 8 · 8 · 8 | 9 | 13 · 13 · 14 | 12 | 12 · 12 · 12 | 12 |
| Components, without external systems | 4 · 4 · 3 | 3 | 5 · 4 · 4 | 4 | 10 · 10 · 9 | 9 |
| Relationships | 3 · 3 · 3 | 2 | 7 · 4 · 3 | 3 | 39 · 47 · 30 | 37 |
| Relationships without a source requirement | 0 · 0 · 0 | 0 | 0 · 0 · 0 | 0 | 0 · 0 · 0 | 0 |
| Issues at each pass → left open, cycles apart | 1 → 0 · 3 → 1 → 0 · 5 → 1 → 0 | 2 → 0 | 6 → 5 → 1 · 12 → 3 → 0 · 9 → 4 → 0 | 5 → 0 | 20 → 11 → 2 · 24 → 13 → 9 · 19 → 11 → 6 | 19 → 4 → 3 → 0 |
| Loop stopped by the pass limit, runs | 0/3 | 0/1 | 1/3 | 0/1 | 3/3 | 0/1 |
| Components in a dependency cycle | – · – · – | – | – · – · – | – | 7 · 4, 4 · – | 3 |
| 4.5 confirmed quanta | 1 · 1 · 1 | 1 | 1 · 2 · 3 | 2 | 1 · 1 · 1 | 1 |
| 4.6 top L1 style | layered · layered · layered | layered | event_driven · event_driven · event_driven | microservices, no clear winner | event_driven · event_driven · event_driven | microkernel |
| 4.8 nodes | 1 · 1 · 1 | 1 | 4 · 6 · 6 | 4 | 4 · 4 · 4 | 4 |
| Tokens per run | 155k | 141k | 283k | 234k | 530k | 670k |
| LLM seconds per run | 203 | 148 | 358 | 275 | 669 | 628 |
| Cost per run at list price | $0.57 | $0.47 | $1.02 | $0.81 | $1.93 | $2.15 |

One run per case shows that the version works end to end and which way it moves, not by how much:

- The loop converges. On `mama-crm` its second pass starts from 4 issues instead of 11 to 13, and it ends with none left. It may
  now take three passes instead of two; the third cost $0.24, about what the run costs more. The three concerns the rechecks added
  were all caused by a change of the pass before (ADR 0018).
- Defects of the earlier runs that did not come back: `biking2` assumes 95 percent coverage where 90 and 95 are both required, lets
  the biker share the location, and offers an API; a component of `mama-crm` processes the scanned documents.
- One that did: `mama-crm` still assumed that an administrator may access only the campaigns they are authorized for, which no
  requirement says (ADR 0003, point 6). The question prompt was corrected: none of three more runs of step 1 assumes it, and
  `clinic`, whose input says whose a record is, still limits patients to their own appointments.
- This `mama-crm` run did not ask whether closing a campaign also deletes evidence whose audit period is not over; it kept such
  evidence and marked that `inferred`. The three runs before and the three of step 1 after it all ask.
- One question of `biking2` is not needed: whether the developers and architects who study its design are actors of the system.

**A revision from a reviewer's comment** (ADR 0023) ran three times, each time on a copy of that `clinic` run. The comment, in
English: "Answer to I1: staff may also book for a patient, but only at their own clinic." Each took 4 calls, about 45 seconds and
$0.15, closed question I1 and made the rule an `explicit` responsibility of the access-control component. What one run left undone
was corrected before the next:

1. One issue stayed open: a pass could not reword a dependency, which still spoke of cancelling and viewing only.
2. Nothing was left open, but a responsibility still said that only patients may book. The pass said that it had to be edited by
   hand, which the UI did not show; the review card now does.
3. With responsibilities reworded too, no responsibility or dependency contradicts the comment, booking is walked through with the
   new rule, and the coverage is as before. Left to the reviewer, by hand: the purpose of two components. The actor of an
   operation is not part of the model, and nothing changes it after step 2.

Run ids: `final-sonnet56-<case>-r1`, `questions-sonnet56-mama-crm-r1..r3`, `questions-sonnet56-clinic-r1` and
`comment-sonnet56-clinic-r1..r3`.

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
| Evidence pooling (book, Model A, practice cases, guidelines), U_L1 = U_char and N, L1 order | The S1 deployment-unit gate (`deploymentUnits`) and `gaps`, which the generator never produces; the range with one quantum and the `NOT_ENOUGH_EVIDENCE` verdict, since the profiles have 2–6 quanta |
| L2 Fit, C, Final, exclusions, the L2_TOSS_UP / WEAK_COMPAT / LOW_FIT flags | Reading and rescaling the hand-off weights, S2 veto and filter, the interface and structure flags the engine does not have |
| Bundles: Q, B, coherence, distinct L2 styles | L2-V review cards and answers, and the architect's decision |

The engine is not in this repo: it lives in the stage's deliverables (`style_selection/engine`). The fixture was
produced with `l2_bundle.py` sha256 `e18717207be1…` and `s3_pooling.py` sha256 `7396200b0ea5…`, reading this repo's
`knowledge/style-selection/` rather than the engine's own copy of the data, and rerunning
`knowledge/style-selection/parity/parity_oracle.py <engine dir> cases.json 60 20261202` reproduces it byte for byte, from a copy
of that folder without the evidence added later (practice cases from PC20 on, Model A sources other than `ALRAZGAN2025_T4`); the
TS check leaves that evidence out by itself.
The engine still has S0 and the structural fit; the oracle sets η = 0 (U_L1 is then U_char exactly), gives it no
structure signals, and passes the mean of the quanta's weights as system weights, as `step.ts` computes them.

## Project structure

```text
src/          Pipeline and API (Node, TypeScript)
  contracts/    Shared types (Zod): input, operation, component, relationship, mapping, finding, patch
  core/         Pure code: ID assignment, reference checks, patch application, dependency-graph analysis; the look of every
                diagram and the only call to plantuml.jar (plantuml*.ts, creole.ts, text-width.ts), the lines drawn on its
                SVG (tidy-lines.ts, which calls the line-*.ts)
  llm/          Everything that touches the provider: client, structured call, retry, log, cache
  steps/        One folder per pipeline step, each with the same set of files
  pipeline/     The only place that knows the order of the steps; the 7 → 5–6 loop; answers and assumptions; the
                revisions the reviewer makes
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
reports/      The proposal stages 4.7 and 4.8 were built on (in Vietnamese), with its sources in research_notes/; written on
              2026-12-05, before the code, and not kept up to date with it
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
`generate.ts` (model → PlantUML, pure) and `render.ts` (runs it through `core/plantuml.ts`).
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
`users`, `sessions` and `case_owners` ([ADR 0004](docs/adr/0004-accounts-and-per-user-data.md)); what users asked of the model,
which the daily limits count, is in `model_uses` ([ADR 0022](docs/adr/0022-invitation-code-and-daily-limits.md)). A step only writes files into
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
  console.log            what run-case printed, for a run started in the UI
  9-review/reviews.json  accept/reject decisions, append-only
  9-review/revision-<m>/ a revision the reviewer made (ADR 0023): request.json (who, why, the edits or the comment and
                         what it answers), output.json (model, mapping, changes), findings.json; for a comment also the step 7 calls (patch/, remap/)
  9-review/comments/     what a comment that made no revision asked and answered, by the time it was sent
  revisions/rev-<m>/     model.json, diagram.puml and diagram.svg of a revision that a later one of the reviewer replaced
  11-quantum/rev-<n>/    stage 4.5 on an accepted revision: proposal.json, rounds.json (feedback history),
                         round-<r>/{review,problem,analysis,options,guard}.json, round-<r>/partitions/ and
                         round-<r>/count/ (the LLM calls' own artefacts), selection.json
```

- **Read a step's artefacts in the order above — the first wrong one tells you where to fix.**
- Steps 5–7 run in a loop, so each pass lives under `<step>/rev-<n>/`. Steps that call the LLM several times use one
  sub-folder per call (`2-workflows/operations-1/`, …).
- From the UI a run has two phases with the same run ID: `clarify` (steps 0–1, then wait for answers) and `build`
  (steps 0 and 2–8 with those answers).
- A run is built once: other answers to step 1 take a new run, which the UI opens with the answers of this one, and
  run-case and the server refuse a second build. The reviewer can change the model of a finished run, which makes its next
  revision: by hand inside the request, or from a comment in a job (phase `revise`). A comment that fails, is stopped or is
  declined leaves the run as it was, with the reason in `summary.revisionFailed`.
- How a run ended is in its `summary`: `status` (`done`, `failed` or `stopped`), `finishedAt`, and an `error` line when it
  was stopped, crashed or could not start.
- Open an artefact at `/api/cases/<case>/runs/<run>/files/<path>` (JSON, or plain text such as `console.log`), or with
  `psql dacn -Atc "select json from artefacts where run_id='<run>' and path='2-workflows/output.json'"`.

</details>

<details>
<summary><b>Where to fix what</b></summary>

| You see | First wrong artefact | Fix in |
|---|---|---|
| A valid input is rejected, or the reverse | (no run yet) | `steps/0-input/rules.ts` |
| The input form writes the wrong JSON, or loses something of an opened one | the request of `/api/check-input` | `web/src/screens/new-run/`: `write-input.ts`, `open-input.ts`, `problems.ts` |
| A finding of step 0 reads wrongly, or "Record as not given" fills the wrong fields | the response of `/api/check-input` | `web/src/screens/new-run/`: `in-words.ts`, `left-out.ts` |
| The LLM returns missing or wrong content | `raw.json` | `steps/<n>/prompt.ts`; if it repeats, fewer fields in `contract.ts` |
| The LLM got it right but a record was dropped | `normalized.json` | `steps/<n>/normalize.ts` |
| A finding is wrong or missing | `findings.json` | `steps/<n>/rules.ts`, by rule ID |
| Duplicate IDs, wrong references | `output.json` | `core/` |
| A patch applied wrongly | `model.json` | `core/` |
| Model right, PlantUML wrong | `diagram.puml` | `steps/8-render/generate.ts` |
| PlantUML right, SVG wrong | `diagram.svg` | `steps/8-render/render.ts` |
| The font, a colour or the frame of a legend, in any diagram | `diagram.puml`, `13-integration/rev-<n>/system.puml`, `14-deployment/rev-<n>/deployment.puml` | `core/plantuml.ts` (skin), `core/plantuml-colors.ts`, `core/plantuml-legend.ts` (legend and its width), `core/plantuml-svg.ts` (ball, socket, arrowhead) |
| The size of the component boxes, or a text breaks at the wrong place | same files | `core/plantuml-box.ts`, `core/text-width.ts` |
| A line takes an odd way, or a number stands at the wrong place, in any diagram | `diagram.svg`, `system.svg`, `deployment.svg` | `core/line-routes.ts` (its way), `core/line-spacing.ts` (its distance to the others), `core/line-labels.ts` (ball and number) ([ADR 0020](docs/adr/0020-lines-of-the-diagrams.md)) |
| Steps in the wrong order or phase | `runs.summary` | `pipeline/run.ts`; the loop: `pipeline/refine.ts` |
| Timeouts, retries, provider errors | `request.json`, `attempts.jsonl` | `llm/`; a setting of `.env` that is not picked up: `core/env.ts` |
| Missing options, or the wrong question assumed | `1-clarify/output.json`, then `model.json` | `steps/1-clarify/`; which questions are assumed: `pipeline/answers.ts` |
| Questions in the wrong order | `1-clarify/output.json` (`normalized.json` keeps the order of the response) | `steps/1-clarify/step.ts` (`askingOrder`); the headings: `web/src/screens/1-clarify/question-groups.ts` |
| Review blocked or recorded wrongly | `9-review/<time>/findings.json` | `steps/9-review/rules.ts` |
| An edit of the reviewer is refused, or does something else | `findings[].path` of the response of `POST .../revisions`, then `9-review/revision-<m>/output.json` | `steps/9-review/rules.ts` (refusals, by `STEP9-` rule ID), `steps/9-review/step.ts` (edits, mapping, change log), `core/patch.ts`; what it does to steps 5 and 6: `pipeline/revise.ts` |
| A comment makes no revision, or the wrong one | `summary.revisionFailed`, then `9-review/comments/<time>/` or `9-review/revision-<m>/patch/raw.json` | `steps/7-restructure/prompt.ts` (`REVIEWER_RULES`), `pipeline/refine.ts` (`refineOnComment`), `pipeline/revise.ts`, `store/run-end.ts` |
| A comment leaves its question open, or closes the wrong one | `9-review/revision-<m>/request.json` (`answers`) | `pipeline/comment.ts` |
| A pass undoes what an earlier one settled | `9-review/revision-<m>/input.json` (`settled`, `earlier`, `retired`) | `pipeline/revision-state.ts` |
| The model editor shows something the saved revision does not | the body of `POST .../revisions`, then `9-review/revision-<m>/request.json` | the preview's rules, which must be the server's: `web/src/screens/edit-model/apply.ts`; the list, undo, folding: `draft.ts`; from a form to edits: `edits.ts` |
| A change is worded wrongly, in the draft or in the list of revisions | `revisions[].changes` of `/api/cases/<case>/runs/<run>` | `web/src/records/change-words.ts` |
| A screen reads the records of the wrong revision | `revisions[].source` of the same response | right source: `web/src/pipeline/revisions.ts`; wrong source: `pipeline/revision-artefacts.ts`, `server/run-view.ts` |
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
| A run says that it stopped or failed, but not why, or it still says `running` | `runs.summary` (`status`, `error`), then `console.log` | how an end is recorded: `store/run-end.ts`, `cli/run-case.ts`, `server/jobs.ts`; whether its process lives: `server/run-process.ts`; the words on the screen: `web/src/layout/failure.ts` |
| A step ran but its artefacts are not in the database | table `artefacts` | `store/scratch.ts`, then `store/pg-run-store.ts` |
| Run history missing or wrong columns | `/api/cases/<case>/history` | `server/run-view.ts`, then `web/src/screens/history/` |
| Sign-in, sign-up or session answers 401 / 403 / 429 unexpectedly | the `/api/auth/...` response | `server/auth-routes.ts`, `server/guard.ts` (session, CSRF), `server/session.ts`, `server/rate-limit.ts`, `server/invitation.ts` (invitation code) |
| A start or a model call answers 429 about runs in 24 hours, or the new-run screen shows a wrong number left | `/api/quota`, table `model_uses` | the rule: `server/quota.ts`; what is given back: `counted` in `server/app.ts`; the rows: `store/pg-user-store.ts` |
| GitHub sign-in fails | redirect to `#/login?error=github` (`github-email`: that email has an account with a password; `#/signup?error=github-invitation`: no account yet, and no invitation code was given), server log | `server/github.ts` |
| A user sees another user's case or run, or not their own | `/api/cases`, `case_owners`, `runs.owner_id` | `server/app.ts`, `store/pg-run-store.ts`, `store/pg-user-store.ts` |
| A screen shows something wrong | the `/api/...` response in the Network tab | wrong response: `server/`; right response: `web/src/screens/<screen>/` |

Rule IDs starting with `STEP<n>-` lead to exactly one `steps/<n>-*/rules.ts`. Rule IDs starting with `LLM-` come
from the wrapper (`src/llm/rules.ts`): `LLM-BUDGET`, `LLM-HTTP-ERROR` (429 and 5xx are retried; 429 waits 20 s, then
40 s), `LLM-NETWORK-ERROR`, `LLM-BAD-RESPONSE`, `LLM-TIMEOUT`, `LLM-NOT-JSON`, `LLM-NOT-OBJECT`, `LLM-TRUNCATED`,
`LLM-DUPLICATE-KEY`, `LLM-FENCED-JSON`. Rule IDs starting with `BASELINE-` come from `eval/baseline-model.ts`, the one-prompt
baseline of the evaluation.

</details>

<details>
<summary><b>Case files</b></summary>

| File | What it is |
|---|---|
| `input.json` | Structured Solution Architect requirements. Never edited by hand once it exists |
| `answers.json` | Questions the Solution Architect has answered: `{ note, answers: [{ question, requirementIds, answer }] }` |
| `source.json` | Origin, licence and conversion rules, for a case taken from elsewhere; for the two cases of 2026-12-29 also the units and nodes of the reference deployment |
| `LICENSE` | The licence of the source, where it asks for a copy of its text |
| `gold/<step>.json` | Hand-written expected output of that step (`{ note, output }`); the input of the next step's tests |
| `gold/<step>.expect.json` | What the live test of that step checks |
| `gold/1-clarify.json` | Expectations for step 1, not a sample output: `mustRaise`, `alreadyInInput`, `thresholds`. `"status": "draft"`: written by Claude and not confirmed yet, so every figure from it is marked `(draft gold)` |
| `gold/seeded-gaps.json` | Stated facts that `pnpm eval:seeded-gap` takes out of a copy of the input, with their exact words. `"status": "draft"`: not confirmed yet |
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
pnpm api              # API only; for UI development also run `pnpm web` (Vite on :5173, proxies /api)
pnpm db init          # create the database of DATABASE_URL (default postgres://localhost:5432/dacn) and its tables
pnpm user add <email> [--name <name>] [--password-stdin]   # create an account from the command line
pnpm user list
pnpm user claim <email>                                     # give every run without an owner to this account
pnpm run-case <case> [--fresh] [--phase all|clarify|build] [--run <id>] [--answers <file>]
pnpm render clinic                    # step 8 only, on the case's gold/model.json; writes to .cache/render/<case>/
pnpm render mama-crm reference        #   or on its reference/model.json (every case but clinic has only that one)
pnpm eval:stability <case> [--runs a,b] [--last N] [--model name]
pnpm eval:baseline <case> --samples 3 --run <id>     # one prompt instead of the pipeline, stored as runs; calls the LLM
pnpm eval:seeded-gap <case> [--score]                # takes stated facts out and looks whether step 1 asks; calls the LLM
pnpm eval:human-check export|summary …               # pages for people to check the LLM judge, and their agreement; no LLM
```

**LLM provider.** Any OpenAI-compatible chat-completions endpoint with strict `json_schema` response format works;
the project was developed with Kimi K3 and Claude Opus 5.5. Successful responses are cached in `.cache/llm/` under a
hash of model, messages, schema, parameters and sample. Requests send no `temperature`, `top_p` or `seed`: the Claude
endpoint rejects the first two and ignores the third (measured 2026-11-29, noted in `src/llm/config.ts`), so cache
replay is how a run is made repeatable. That endpoint also ignores `reasoning_effort`: `LLM_REASONING_EFFORT` changes nothing for a Claude model
behind it.

## Scope and limitations

- Implemented: report stages 4.2–4.8, from requirements to a deployment model, without the knowledge retrieval of 4.4.
  4.6 also runs from the command line, on a hand-written quantum profile or on one built from a run (`pnpm style --run`).
- 4.6 takes the quanta of the confirmed 4.5 selection (only while it is CURRENT), the qualities of the labels its round
  applies with equal weights (stage 4.5 has no reviewed weights w_q,c yet, ADR 0009), and the edge modes and confirmed
  stores of that round's reviewed problem (ADR 0005, ADR 0006). No source rates the styles on privacy, auditability or
  deployment, nor service-based and modular monolith on security; such a quality scores 0.5, and 4.6 reports one that
  nobody rates for the styles in question as `STEP12-UNKNOWN-CHARACTERISTIC`. When sources rate the style ranked first on
  less than half of the system weight, the result is `NOT_ENOUGH_EVIDENCE`: the ranking is information, and going on without
  a style is the main way on (ADR 0021).
- 4.8 never lets the LLM choose placement; with no fact separating them, every artifact shares one node of unstated kind.
- Clarification blocks downstream work by batch of questions rather than by scope; resume works per step, not per
  record. A review is of a whole revision: the reviewer accepts it or changes it into the next one, but cannot accept a
  part of it or accept it on a condition. Nothing checks an edit by hand against the requirements (ADR 0023).
- LLM judgement on ambiguous items varies between runs; results are reported with their stability, and the platform
  is a decision-support tool: a person reviews every model.
- The converted cases describe public systems an LLM may have seen during training; their reference
  architectures are comparison points, not ground truth.

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) for the setup, the conventions that keep a
step's failure in one folder, and how to propose a change to a prompt or contract.

## License

The code is released under the [MIT License](LICENSE).

The data of the converted cases keep the licence of their source:

| Case | Source | Licence |
|---|---|---|
| `mama-crm`, `biking2` | [arc42 examples](https://github.com/arc42/examples.arc42.org-site), Gernot Starke and contributors | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| `nfdi4earth` | [NFDI4Earth Software Architecture Documentation](https://doi.org/10.5281/zenodo.14534839), Christin Henzen and the NFDI4Earth consortium, as reproduced by the arc42 examples | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) |
| `heldenhelfer` | [Heldenhelfer](https://gitlab.opencode.de/wuerzburg/heldenhelfer), Copyright (c) 2025 Smarte Region Würzburg | [MIT](cases/heldenhelfer/LICENSE) |

The requirement texts are restated, not quoted; each `source.json` records the pinned source, the changes and the conversion
rules. PlantUML is downloaded separately and keeps its own license.

## Acknowledgements

- Ho Chi Minh City University of Technology (HCMUT), where this work was carried out as a capstone project; the
  design is in [`docs/report.pdf`](docs/report.pdf).
- [arc42](https://arc42.org) and the authors of its examples, for the public systems behind three of the cases, and Smarte
  Region Würzburg for one more.
- [PlantUML](https://plantuml.com) and [Graphviz](https://graphviz.org) for rendering.
