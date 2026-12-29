# Contributing

Thanks for your interest in Component Model Studio. This guide covers how to set up the project, the conventions
that keep it easy to debug, and what a good pull request looks like.

## Ground rules

- **The design is the report.** [`docs/report.pdf`](docs/report.pdf), chapters 3–4, defines inputs, steps and
  records. If code has to deviate from it, say why in the pull request and, for a lasting decision, in an ADR.
- **The LLM proposes; code decides structure.** Code assigns IDs, checks references, derives reverse relations,
  coverage and revisions. A prompt never asks the model for something code can compute.
- **Never invent business facts.** Missing information becomes a question for the Solution Architect or an `unknown` label.
- **Small changes with tests.** One concern per pull request, tests included.

## Setup

Requirements: Node.js ≥ 24, pnpm 10, PostgreSQL ≥ 14, Java 17+ and (optionally) Graphviz; on Linux also the font
Liberation Sans (`apt install fonts-liberation`), which stands in for Arial.

```bash
pnpm install
cp .env.example .env     # LLM endpoint, key and model; DATABASE_URL if not the default
curl -fsSL -o tools/plantuml.jar \
  https://repo1.maven.org/maven2/net/sourceforge/plantuml/plantuml/1.2026.10/plantuml-1.2026.10.jar
pnpm db init
```

Before opening a pull request:

```bash
pnpm typecheck
pnpm test                # no LLM, no database needed
pnpm exec vite build web # if you touched web/
```

`.env` holds your API key: never commit it, and never put keys in logs, artefacts or test fixtures.

## Where code goes

Read the map in [README.md](README.md#project-structure) before creating a file.

- **One folder per pipeline step** (`src/steps/<n>-<name>/`) with the same files: `contract.ts`, `prompt.ts`,
  `normalize.ts`, `rules.ts`, `step.ts`, `step.test.ts`, `step.live.test.ts`. One responsibility per file; ask
  before adding a different kind of file.
- **Steps never import each other.** Import direction: `contracts ← core ← llm ← steps ← pipeline ← server, cli`;
  `store/` is used only by `pipeline/`, `server/` and `cli/`. Only `pipeline/run.ts` knows the order of the steps.
- **Rule IDs** have the form `STEP<n>-<NAME>` and are defined only in that step's `rules.ts`. Every finding carries
  a rule ID.
- **UI**: one folder per screen in `web/src/screens/<name>/`, one job per file, no file much longer than 150 lines;
  shared parts go to `records/`, `layout/` or `ui/`. Style with Tailwind utilities and the tokens in
  `web/src/styles.css` only.
- **Dependencies**: open an issue before adding one. No ORM, migration tool, queue, agent framework or monorepo.

## Changing a prompt or a contract

LLM output problems are handled in this order, and the pull request should say which one applies:

1. Should this be a finding rather than a failure?
2. Can `normalize.ts` handle it?
3. Can the call be split, or a field removed?
4. Can the prompt be clearer?

Adding a rule, a field or a contract version is the last resort and needs numbers from real runs. There is one
contract and one prompt set per step — history lives in git, so no backward-compatibility code.

Schemas sent to the provider stay in a simple subset: flat objects, arrays, strings and typed enums; no `oneOf`,
`const`, `pattern` or `format`. `src/llm/schema.ts` enforces this and fails in a unit test.

**An example in a prompt never comes from a case under `cases/`.** Use the domain of a library that lends books, as the
prompts and the judge rubric do: an example taken from a case gives its answer away, and a better score then says
nothing. `src/contracts/glossary.test.ts` looks for words of the cases in every prompt. A new case needs a line of its own
words there; the test fails without one.

**A change to a prompt or contract is not done until it has run against the real LLM:**

```bash
LIVE_LLM=1 pnpm vitest run src/steps/<n>-<name>/step.live.test.ts
```

Live tests read the previous step's gold fixture (`cases/<case>/gold/`), not live output. Report in the pull request
what you measured: records kept, findings by rule ID, and how stable the result was across samples. For changes that
affect the final model, compare stored runs with `pnpm eval:stability <case>`.

## Tests

- Write the gold fixture first, then the prompt: `cases/<case>/gold/<step>.json` is the hand-written expected output.
- Unit tests never call the LLM; normalizers, validators, the patch applier and the renderer run on fixtures.
- A bad LLM output caught in a log becomes a regression test.
- `cases/<case>/input.json` is never edited by hand once it exists.

## Pull requests

- Branch from `main`; use [Conventional Commits](https://www.conventionalcommits.org/) (`feat(2-workflows): …`,
  `fix(pipeline): …`, `docs: …`), in English.
- When fixing a bug, name the first artefact that was wrong and the file you changed (see
  [Where to fix what](README.md#developer-guide)).
- Fill in the pull request template; screenshots for UI changes at desktop and phone width.

## Documentation

Documentation lives in `README.md`, `CONTRIBUTING.md` and `docs/adr/`. An architecture decision gets an ADR of at
most one page (`docs/adr/NNNN-title.md`: context, decision, consequences). Please do not add other documents
without discussing them first.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
