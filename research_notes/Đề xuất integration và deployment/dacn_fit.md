# How stages 4.7 (integration) and 4.8 (deployment) fit the DACN_new codebase

All paths are relative to the repo root unless they start with `~`. Sources are local files (no web sources were needed or used); a "source" below is `file:lines`. Database facts come from read-only `psql dacn` queries run on 2026-12-05. No repository file was modified.

## Q1. What binding constraints does the repo impose on a 4.7/4.8 design?

### Takeaway
4.7 and 4.8 are explicitly out of scope in the current `CLAUDE.md` ("design later"), and the report has **no** sections 4.6–4.8 at all, only Figure 4.1, Table 4.1, §3.3 and PFR-07/08. So the design needs an ADR (≤ 1 page) plus a `CLAUDE.md` scope update before code, as was done for 4.5 (ADR 0006). It must also follow the step-folder, record-level-finding, shallow-schema and no-new-dependency rules.

### Cited Findings
- **Scope today:** "Ngoài phạm vi lúc này: knowledge retrieval (4.4), integration (4.7), deployment diagram (4.8); thiết kế 4.7/4.8 làm sau." — [CLAUDE.md:26](../../CLAUDE.md). The 4.5 precedent: commit `984cb7c` "docs: CLAUDE.md scope now includes stage 4.5 in the repo (ADR 0006)", which changed exactly that one line — `git show 984cb7c --stat`.
- **Plan conflict:** the 4-week plan says week 4 is "Đo, dự phòng, viết Chương 5. Không thêm tính năng" — [CLAUDE.md:164](../../CLAUDE.md). The deadline is about 11/12/2026, and one person does all the work — [CLAUDE.md:22](../../CLAUDE.md). Today is 05/12, so about 6 calendar days remain.
- **Report coverage:** `docs/report.pdf` has 40 pages (`pdfinfo`; CLAUDE.md:6 says 41). Its TOC ends at "4.5 Quantum Identification and Profiling … 33", followed by the Bibliography at 36. There are **no sections 4.6, 4.7, 4.8 or 4.9** — `pdftotext -layout docs/report.pdf` TOC lines 106–112. What the report does say about 4.7/4.8:
  - Figure 4.1 places "4.7 System-Wide Architecture Integration and Validation → Proposed System Architecture → 4.8 Deployment Model and Diagram Generation → Deployment Diagram" (report p.17).
  - Table 4.1: 4.7 input = "Quantum relationships, local style proposals, and system-wide requirements"; output = "An architectural proposal and a record of checks and unresolved issues". 4.8 input = "Architectural proposal, component model, and deployment constraints"; output = "Deployment model and diagram, with links to the logical design" (p.18).
  - §3.3.1: the deployment diagram "describes software artifacts, deployment nodes or execution environments, artifact placement, and relevant communication paths … generated from the architectural proposal after system-wide integration and checks. The placement must account for the supplied operating conditions and constraints; it must not assume that every logical component requires a separate service or server" (p.13).
  - §3.3.2: the system-wide proposal "records the outcome of compatibility and constraint checks … an intermediate design result used to generate the deployment model, rather than a substitute for the deployment diagram" (p.14).
  - PFR-07: "combine local style choices into a system-wide proposal and check cross-quantum interactions, shared constraints, and relevant end-to-end quality scenarios. Detected conflicts shall be reported with the affected design elements and shall be resolved or explicitly marked as outstanding before the proposal is accepted" (p.14–15).
  - PFR-08: "derive artifacts, execution environments, placement, and communication paths from the architectural proposal … check references within the deployment model and consistency with the component model before producing the deployment diagram. Decisions that still depend on missing deployment information shall remain visible as provisional" (p.15).
  - PFR-10: export rendered diagrams plus source plus model, identifying the revisions (p.15).
  - PQR-01: "deployment decisions should have inspectable links to requirements, accepted design decisions, or supporting sources" (p.15).
  - PQR-02: "Component and deployment views must agree on the relevant responsibilities and interactions" (p.15).
  - §3.5: "A particular cloud provider, database product, service architecture, or container platform is not prescribed unless justified by the target system's requirements or an accepted design decision" (p.16).
  - §3.6: "automatically provisioning infrastructure or deploying an executable application is not established as a required function" (p.16).
  - §4.5.1: "The source's three stages map to Sections 4.5–4.7; deployment follows in Section 4.8" (p.33). Review, traceability and revision handling are "planned for Section 4.9" (p.18).
- **What binds the design:** the pdf in the repo contains no 4.6/4.7 text, so only Table 4.1, §3.3 and PFR-07/08 constrain it.
- **Step folder rule:** each step is one folder `src/steps/<n>-<name>/` with `contract.ts, prompt.ts, normalize.ts, rules.ts, step.ts, step.test.ts, step.live.test.ts`; "không thêm file loại khác nếu chưa hỏi" — [CLAUDE.md:111](../../CLAUDE.md). Steps without an LLM (0, 8, 9, 12) have no `prompt.ts`/`normalize.ts`. Step 8 adds `generate.ts` and `render.ts`; step 12 adds `knowledge.ts`, `evidence.ts` and `rank.ts` — [README.md:299-302](../../README.md). Step 11 also has extra files (`solver.ts, engine.ts, guard.ts, count.ts, search.ts, enumerate.ts, costs.ts`) — `ls src/steps/11-quantum`.
- **Numbering precedent:** "Numbered 12: artefacts 10-llm-review (4.4) and 11-quantum (4.5) belong to the stages before it" — [src/steps/12-style/contract.ts:7-8](../../src/steps/12-style/contract.ts). So the next free numbers are `13-` and `14-`.
- **Rule IDs** have the form `STEP<n>-<NAME>` and are defined only in that step's `rules.ts` — [CLAUDE.md:112](../../CLAUDE.md). A Finding has `{ruleId, severity: blocking|warning|info, path (JSON pointer), message, recordId?}` — [src/contracts/finding.ts:3-17](../../src/contracts/finding.ts).
- **Import direction:** "Các bước không import lẫn nhau. contracts ← core ← llm ← steps ← pipeline ← server, cli … Chỉ pipeline/ biết thứ tự bước" — [CLAUDE.md:113](../../CLAUDE.md); also [README.md:274-282](../../README.md).
- **Artefacts:** every step writes `input.json, request.json, raw.json, normalized.json, output.json, findings.json` under `<step>/…` into `artefactDir`. The pipeline saves them to the `artefacts` table, and steps never touch the DB — [CLAUDE.md:115](../../CLAUDE.md); [docs/adr/0002-runs-in-postgresql.md:11-16](../../docs/adr/0002-runs-in-postgresql.md).
- **Three check layers:** shape is prevented by structured output; references are restricted to a per-call `enum`, and a stray reference is dropped with a finding; meaning checks "Không bao giờ chặn" — [CLAUDE.md:62-68](../../CLAUDE.md). Validation is per record; the LLM gives only judgements and code derives IDs and reverse relations — [CLAUDE.md:70-71](../../CLAUDE.md). On re-runs, ask for patch operations instead of regenerating — [CLAUDE.md:74](../../CLAUDE.md).
- **Provider schema subset:** "object phẳng, array, string, enum có type. Không oneOf, const, pattern, format" — [CLAUDE.md:52](../../CLAUDE.md). Claude rejected a 9-list patch schema with "compiled grammar is too large" (8 lists maximum) — [src/steps/7-restructure/contract.ts:39-44, 92](../../src/steps/7-restructure/contract.ts). One added `mode` enum also triggered the refusal — [docs/adr/0005-relationship-mode-and-data-policy.md:13](../../docs/adr/0005-relationship-mode-and-data-policy.md). Integers with bounds are outside the subset, so 4.5 uses a string enum "1".."n" — [src/steps/11-quantum/contract.ts:383-386](../../src/steps/11-quantum/contract.ts).
- **Rate limit:** Moonshot allows 3 requests per minute, one at a time; 429 waits 20 s, then 40 s — [CLAUDE.md:99](../../CLAUDE.md). The server runs one job at a time — [docs/adr/0004-accounts-and-per-user-data.md:17](../../docs/adr/0004-accounts-and-per-user-data.md).
- **Stack limits:** "Không thêm: NestJS, Next.js, ORM, công cụ migration, queue, monorepo nhiều package" — [CLAUDE.md:105](../../CLAUDE.md). "Hỏi trước khi thêm dependency mới" — [CLAUDE.md:181](../../CLAUDE.md). Docs are limited to README, CONTRIBUTING, CLAUDE.md and ADRs of at most one page each — [CLAUDE.md:55](../../CLAUDE.md).
- **No invented facts:** "Không bịa business fact. Thiếu thì thành câu hỏi … hoặc `unknown`" — [CLAUDE.md:180](../../CLAUDE.md). A skipped question proceeds with the recommended option as `assumedAnswer`, the question stays open, and records that rest on the assumption are `unknown` — [docs/adr/0003-question-options-and-assumed-answers.md:13-17, 27](../../docs/adr/0003-question-options-and-assumed-answers.md).

### Inferences
- Step 1 of any plan: write ADR 0007 (4.7) and possibly ADR 0008 (4.8), each one page. They should say that the report has no 4.7/4.8 section and that Table 4.1, §3.3 and PFR-07/08/10 with PQR-01/02 are the only binding text. Then change CLAUDE.md:26 the way commit 984cb7c did for 4.5.
- Use folders `src/steps/13-integration/` and `src/steps/14-deployment/` and rule prefixes `STEP13-` / `STEP14-`. Put run orchestration in `src/pipeline/integration-run.ts` and `deployment-run.ts`, mirroring `style-run.ts` and `quantum-run.ts`. Put screens in `web/src/screens/13-integration/` and `14-deployment/`.
- Any LLM call in 4.7/4.8 must use flat records, at most about 6–8 arrays, and per-call enums of IDs. Integer fields must be string enums. Mama-crm has 51 requirements and 7–14 components, so prompts must be split by group (e.g. one call per quantum or per constraint batch) to keep outputs small.
- Adding features in what the plan calls week 4 contradicts CLAUDE.md:164. The user decided at least the 4.5 port on 03/12, so that deviation already exists. The proposal should state the trade-off against Chapter 5 writing and measurement explicitly.

### Gaps
- CLAUDE.md says the report is 41 pages while the repo pdf has 40. No 4.6–4.9 text exists in this pdf. The "style report v0.13" used for 4.6 is outside the repo (README.md:241). No equivalent design document for 4.7/4.8 was found.
- Whether the user wants the UI journey to *end* at a 4.8 diagram for the thesis demo, or accepts a CLI-only 4.7/4.8, is not recorded anywhere.

## Q2. What data does a run hold by the end of 4.6, and in what shape?

### Takeaway
A run has all the logical inputs 4.7/4.8 need: requirements with constraints, data with policy, relationships with mode, characteristics including the non-architectural `deployment` ones, step 5 scenarios, the confirmed quanta and the 4.6 decision. However:
- No deployment facts are extracted anywhere.
- 4.6 drops non-architectural characteristics, so clinic's "local only" R5 never reaches 4.6.
- `neededBy: later` questions such as operational load are parked and not passed on.
- The only stored clinic run with a 4.6 result is `INCOMPATIBLE`/`HUMAN_REJECTED`.

So 4.7/4.8 cannot require an approved style.

### Cited Findings
- **Input contract.** `SystemInput` has `title, context, actors[], functional_requirements[], non_functional_requirements[], constraints[]` (priority `must` only), `design_preferences.metric_priorities` (4 metrics) and `operating_conditions{critical_scenarios, expected_load, peak_load, data_volume, growth, resource_budget}` (all nullable text). `project_details{scope_exclusions, external_systems, data_context}` is also present — [src/contracts/input.ts:62-97](../../src/contracts/input.ts).
- **Clinic input:**
  - R3: "Server p95 không quá 2 giây với 50 người dùng trong 30 phút".
  - R4: owner/clinic access.
  - R5 (constraint, must): "App và database chạy local; dữ liệu lịch hẹn không gửi ra ngoài", with AC "App và database triển khai trong môi trường local" / "Không có luồng gửi dữ liệu lịch hẹn ra ngoài".
  - `external_systems: null`, every operating condition except `critical_scenarios` and `peak_load` is null.
  - Source: [cases/clinic/input.json](../../cases/clinic/input.json).
- **Mama-crm input:** 19 FR, 19 NFR, 13 constraints. Rich deployment constraints:
  - CON-002 Java runtime > 1.6
  - CON-003 Oracle Database (licensing)
  - CON-004 Linux, preferably hardened RHEL
  - CON-010 "Every MaMa-CRM campaign instance shall be operable in its own virtual machine"
  - CON-011 batch/background mode
  - CON-012 Eclipse plugin or browser configuration
  - CON-016 purgeable data
  - NFR-PERF-001/002 throughput (250,000 docs in 24 h; 100,000 CSV records in 30 min)
  - NFR-SEC-001 mandator isolation
  - NFR-SEC-003 PCI DSS
  - All operating conditions are null and `project_details` is null.
  - Source: [cases/mama-crm/input.json](../../cases/mama-crm/input.json), printed via python.
- **Biking2 (KB case-000002):** 16 constraints incl. CON-001 Java 8 / Spring Boot, CON-004 "deployable through standard means on a Linux-based server", CON-005 memory-constrained shared or cloud host — [cases/biking2/input.json](../../cases/biking2/input.json); [cases/biking2/source.json](../../cases/biking2/source.json).
- **Component model:** `Component{id,name,kind: component|external_system,purpose,responsibilities[{id,text,sourceRequirementIds,basis}],boundaryRationale}` and `Relationship{id,from,to,capability,sourceRequirementIds,basis,mode: sync|async|unknown (default unknown),rationale}` — [src/contracts/model.ts:13-63](../../src/contracts/model.ts). The run's `model.json` adds `revision, stopped, openIssueIds, questions, openQuestions` — [src/pipeline/run.ts:134](../../src/pipeline/run.ts).
- **Step 2 data:** `DataRecord{id,name,readBy,writtenBy,policy: keep_shared|splittable|unknown,policyReason}` — [src/contracts/workflows.ts:46-61](../../src/contracts/workflows.ts). In clinic gold, D1 Slot and D2 Lịch hẹn are `keep_shared`; D3 history, D4 patient record and D5 clinic data are `splittable` — [cases/clinic/gold/2-workflows.json](../../cases/clinic/gold/2-workflows.json) (`analysis.data`).
- **Step 5 scenarios:** `ScenarioRecord{id,name,workflowId,kind,sources,componentIds,relationshipIds,walkthrough,status,uncovered,assumptions}` — [src/contracts/interactions.ts:29-48](../../src/contracts/interactions.ts). These are usable for end-to-end checks across quanta (PFR-07 "end-to-end quality scenarios").
- **Step 6 characteristics:** `CharacteristicRecord{id,quality (incl. 'deployment'),name,sourceRequirementIds,operationIds,componentIds,priority,goal,conditions,architectural:boolean,effect,verification,question}` — [src/contracts/characteristics.ts:12-54](../../src/contracts/characteristics.ts). Clinic gold has:
  - CH2 performance (R3), `architectural: false`, components C1 and C3, conditions "50 người dùng trong 30 phút … chưa biết tải đỉnh".
  - CH4 `quality: 'deployment'` (R5), `architectural: false`, `componentIds: []`.
  - Source: [cases/clinic/gold/6-characteristics.json](../../cases/clinic/gold/6-characteristics.json).
- **4.6 profile filter:** the profile keeps only `c.architectural === true` needs — [src/pipeline/style-profile.ts:120](../../src/pipeline/style-profile.ts). It always sends `mustLinks: [], gaps: []` — [src/pipeline/style-profile.ts:146](../../src/pipeline/style-profile.ts). Deployment and performance needs that are not architectural (R3, R5 in clinic) therefore never reach 4.6. 4.7/4.8 must read them straight from step 6 and the input.
- **Parked step 1 questions:** `neededBy: "later"` marks "the answer only matters for deployment or runtime decisions (sizing, capacity, infrastructure, operations)" — [src/steps/1-clarify/prompt.ts:29](../../src/steps/1-clarify/prompt.ts). Such questions are assumed but **not** passed to steps 2–7 — [src/pipeline/answers.ts:16-21, 46](../../src/pipeline/answers.ts); [docs/adr/0003-question-options-and-assumed-answers.md:28](../../docs/adr/0003-question-options-and-assumed-answers.md). Example: clinic run `2026-12-03T06-52-12-853Z`, issue I7 `later` on R3: "Tải dự kiến khi vận hành là bao nhiêu?" with 3 options, recommended index 0 ("Chưa biết tải vận hành; chỉ dùng điều kiện kiểm thử R3…") — DB `1-clarify/output.json`.
- **Revision lookups:** revision 0 = steps 3–6; revision n = `7-restructure/rev-(n−1)`. `isAccepted` means the latest step 9 review of that revision is "accept". Helpers `revisionComponents`, `operationHolders`, `revisionMapping` and `revisionCharacteristics` already exist — [src/pipeline/revision-artefacts.ts:4-44](../../src/pipeline/revision-artefacts.ts).
- **4.5 Selection record:** `{id, option A|B|C|null, modified, groups: string[][], k, score, vector, guardStatus PASSED|PASSED_WITH_WARNINGS, guardWarnings, guardDigest, inputDigest, actor, rationale, recordedAt, provenance:'HUMAN_DECISION'}` — [src/steps/11-quantum/contract.ts:278-294](../../src/steps/11-quantum/contract.ts).
  - Stored at `11-quantum/rev-<n>/selection.json` with `round` — [src/pipeline/quantum-run.ts:58-61, 252](../../src/pipeline/quantum-run.ts).
  - `confirmedQuantum(run, revision)` returns `{revision, selection, problem (reviewed QuantumProblem), state}` only while the recheck is `CURRENT`; otherwise it throws `QuantumRefused` (STALE) — [src/pipeline/quantum-run.ts:280-304](../../src/pipeline/quantum-run.ts).
  - `QuantumProblem` = `components[{id,name}]`, `edges[{id,source,target,mode SYNC|ASYNC|UNKNOWN,weight,localTransaction,basis}]`, `stores[{id,name,members,policy KEEP_SHARED|SPLITTABLE,weight,basis}]`, `keepApart`, `labels` — [src/steps/11-quantum/contract.ts:16-65](../../src/steps/11-quantum/contract.ts).
  - External systems are excluded from quanta ("not deployed by this system") — [docs/adr/0006-quantum-stage-in-repo.md:12](../../docs/adr/0006-quantum-stage-in-repo.md).
  - Quanta have **no names** in the selection; names are derived as `label: member names joined by ' + '` — [src/pipeline/style-profile.ts:133-137](../../src/pipeline/style-profile.ts).
- **4.6 output:** `StyleRecommendation{state RECOMMENDED|INCOMPATIBLE, assumptions, weights, signals, s1, s2, l1[], top3, bundles[{id,rank,l1,uL1,q,b,coherence,distinctL2,quanta[{quantumId,best{style,fit,c,final}|null,runnerUp,candidates,excluded,forced,flags}],flags}], cards, proposals, diagnostics, params}` — [src/steps/12-style/contract.ts:165-236](../../src/steps/12-style/contract.ts).
  - `DecisionRecord{id, decision HUMAN_APPROVED|HUMAN_REJECTED, l1, comment, recommendationHash, decidedAt}` — [src/steps/12-style/contract.ts:106-122](../../src/steps/12-style/contract.ts).
  - Artefacts: `12-style/rev-<n>/{profile,input,review,output,findings,decisions}.json` + `recommendations/<hash>.json` — [src/pipeline/style-run.ts:9-13, 37, 94-106](../../src/pipeline/style-run.ts).
  - The recommendation always carries the assumption `'QUANTUM_IS_DEPLOYMENT_UNIT'` — [src/steps/12-style/step.ts:89](../../src/steps/12-style/step.ts).
  - `QuantumInput.deploymentUnits{value single|multiple|either|unknown, status APPROVED|UNDER_REVIEW}` exists in the 4.6 input — [src/steps/12-style/contract.ts:47-50](../../src/steps/12-style/contract.ts) — but `style-profile.ts` never fills it (fields built at lines 133-147).
- **Style knowledge usable by 4.7/4.8:** `knowledge/style-selection/04_compatibility/style_features.csv` gives per style:
  - `distribution`: `single_node` for layered, modular_monolith, pipeline, microkernel; `multiple_nodes` for service_based, event_driven, space_based, orchestration_soa, microservices.
  - `supported_data_transfers`, `triggering_capability`, `ext_quantum_is_one_unit`, `ext_central_coordinator`.
  - `compatibility_checks.json` has, per `L1|L2` pair, a value C and checks with design rules. Example: microservices|layered #15 "Every quantum is a deployment unit reached over the network; its own endpoint (API, consumer) resolves this"; #4 "Bridging connectors must enter a layered quantum at its top layer (its API)".
  - Source: those files, read via python/head.
- **Live state in the DB (read-only queries):**
  - Runs per case: clinic 40, mama-crm 7, biking2 8.
  - Only two clinic runs have a 4.5 `selection.json`; only `clinic/2026-12-03T06-52-12-853Z` has a 4.6 decision.
  - That run's selection: groups `[["C1"],["C2","C3","C4"]]`, k = 2, PASSED_WITH_WARNINGS ("1 mix(es) of different characteristics inside one quantum (S69-SCOPE)"), actor "smoke".
  - Its 4.6 output: `state: INCOMPATIBLE, top3: []`. Decision D1 `HUMAN_REJECTED`: "No style can be ranked: step 6 found only data_integrity and security, which the style knowledge does not rate …".
  - Its model rev 2: C1 Quản lý lịch hẹn, C2 Hồ sơ bệnh nhân, C3 Dữ liệu phòng khám, C4 Kiểm soát phạm vi truy cập; REL2 C2→C4 sync inferred, REL3 C3→C4 sync inferred; 5 open questions.
  - No mama-crm or biking2 run has a step 9 "accept", so none can enter 4.5–4.6 (no `9-review/reviews.json` rows for them).

### Inferences
- **Integration inputs available without new LLM work:**
  - quanta (selection.groups);
  - cross-quantum edges with reviewed modes, each mapping back to relationship ids (`QuantumEdge.id`/`basis`);
  - stores with policy, plus which quanta use them;
  - the chosen L1 and per-quantum L2 (only when HUMAN_APPROVED);
  - step 5 scenarios projected onto quanta, which give cross-quantum hops per scenario and sync chains;
  - step 4 mapping, which gives each NFR/constraint the components and hence the quanta it covers;
  - constraints and NFRs from `0-input/output.json`.
- **Deployment inputs missing:** node or execution-environment facts (runtime, OS, DB product, VM isolation, location or data residency, load) exist only as natural-language text in constraints, NFRs, step 6 `deployment` characteristics and parked `later` questions. Something has to turn them into records: one small LLM classification call, or a human form.
- **Required fallback:** on today's data, a 4.7 that requires `HUMAN_APPROVED` would never run on clinic. 4.7 should accept "no approved style" by setting each quantum's style to `unknown` with a warning finding and marking the result provisional (PFR-08 "provisional").
- **Deployment-unit link:** 4.6's own assumption `QUANTUM_IS_DEPLOYMENT_UNIT` is the natural default for 4.8, with one deployable artifact per quantum. The style `distribution` feature then says whether a quantum's L2 style implies one node or several nodes.
- **Revision guard:** reuse the same guard as 4.5/4.6, i.e. work only on the accepted revision. Also refuse when the 4.5 selection is STALE (reuse `confirmedQuantum`), or allow groups by hand as 4.6 does (`--groups`).

### Gaps
- No run of mama-crm or biking2 has an accepted revision, a 4.5 selection or a 4.6 decision. Testing 4.7/4.8 on them first requires running 4.4 → 4.6 on them, and 4.6 on mama-crm may also come out INCOMPATIBLE. Not checked.
- Whether 4.6 decisions on non-clinic cases ever yield `RECOMMENDED` with real cases is unknown. Only the worked example and 60 synthetic parity profiles show it (README.md:212-226).

## Q3. What existing rendering, run-orchestration and UI code can 4.7/4.8 reuse?

### Takeaway
Step 8 already offers a pure model→PlantUML generator, a jar runner that never throws and an SVG/declared-element check. The 4.5/4.6 stages offer a ready template for a reviewed, append-only, revision-scoped stage: refusal classes, `withScratch` for LLM artefacts, routes and a screen folder. But steps cannot import each other, so a deployment step cannot call `8-render/render.ts` directly. The UI already reserves locked stations for 4.7 ("System architecture") and 4.8 ("Deployment diagram").

### Cited Findings
- **Generator:** `generate(rawModel, options)` is pure, has stable ordering, escapes text (`escapeText` → `<U+XXXX>`), wraps labels and colours by basis (black explicit / grey inferred / orange unknown with "(?)"). It adds «sync»/«async» marks, a legend, and a compact numbered table when there are more than 8 relationships — [src/steps/8-render/generate.ts:5-190](../../src/steps/8-render/generate.ts).
- **Renderer:** `renderSvg` spawns `java -jar tools/plantuml.jar -charset UTF-8 -tsvg -pipe` with a 60 s timeout. It never throws; any failure becomes `STEP8-RENDER-FAILED` (blocking). `graphvizAvailable()` checks for `dot` — [src/steps/8-render/render.ts:7-79](../../src/steps/8-render/render.ts).
- **Step wiring:** `renderModel` runs generate → blocking check → render → `checkRendered` — [src/steps/8-render/step.ts:28-40](../../src/steps/8-render/step.ts).
- **Rule IDs:** `STEP8-SCHEMA, DUPLICATE-ID, DANGLING-REF, SELF-RELATION, ISOLATED-COMPONENT, NO-COMPONENTS (blocking), RENDER-FAILED (blocking), RENDER-MISMATCH, LAYOUT-FALLBACK`, with per-record drop semantics — [src/steps/8-render/rules.ts:5-28](../../src/steps/8-render/rules.ts).
- **SVG check:** `checkRendered` counts `<g class="entity">` whose `data-qualified-name` ends in alias `n<k>`, and `<g class="link">`, so it is "Tied to PlantUML 1.2026.10" — [src/steps/8-render/rules.ts:192-216](../../src/steps/8-render/rules.ts). The jar is version 1.2026.10 — [README.md:118-119](../../README.md).
- **Report task:** report §4.3.6 step 8.3: "Do not invent interfaces or deployment mechanisms"; 8.4: "compare generated elements and relations against the selection" (p.25). That is the same validate → select → generate → render-and-compare split, and it transfers to a deployment diagram.
- **Stage template from 4.6** (`style-run.ts`):
  - `acceptedRevision()` refusal ("Revision n has no Human Review 'accept'"), artefacts under `<stage>/rev-<n>/`, an append-only `decisions.json`, and a snapshot of the recommendation each decision was made on (`recommendations/<hash>.json`).
  - The functions `styleStatus / computeStyle / answerStyleCards / decideStyle` map to the routes `GET/POST /api/cases/:case/runs/:run/style`, `/style/answers` and `/style/decision`.
  - Source: [src/pipeline/style-run.ts:37-107](../../src/pipeline/style-run.ts); [src/server/app.ts:408-441](../../src/server/app.ts).
- **Stage template from 4.5** (`quantum-run.ts`):
  - Rounds that are never rewritten ("a change is a new round"), LLM calls run through `withScratch(run, path, call)` so their artefacts land under the round folder, and `QuantumLlmFailed` maps to HTTP 502.
  - Digest-based STALE detection uses `core/digest.ts` `digestOf`.
  - Source: [src/pipeline/quantum-run.ts:20-26, 141-158, 188-231](../../src/pipeline/quantum-run.ts); [src/core/digest.ts:6-19](../../src/core/digest.ts).
  - The LLM step pattern (calls that never throw, findings on failure, `CallUsage` per call) is in [src/steps/11-quantum/step.ts:17-55](../../src/steps/11-quantum/step.ts). `callStructured({step,name,schema,messages,artefactDir,sample,useCache,reasoningEffort,maxOutputTokens})` is in [src/llm/structured.ts:14-31](../../src/llm/structured.ts).
- **Core helpers:** `cycles(nodes, edges)` in [src/core/graph.ts:8](../../src/core/graph.ts) (useful for sync cycles across quanta); `writeArtefact`/`moveArtefacts` in [src/core/artefacts.ts:9-15](../../src/core/artefacts.ts).
- **UI stage metadata:**
  - 4.7 `{short:'Integration', released:false, diagram:'System architecture', input:'Relations between quanta, proposed styles, system-wide requirements', output:'Architectural proposal, verification results, unresolved issues'}`.
  - 4.8 `{short:'Deployment', diagram:'Deployment diagram', input:'Architectural proposal, component model, deployment constraints'}`.
  - "Releasing a stage: set `released` and list its `steps`". `integrated: true` makes a preview reachable.
  - Source: [web/src/pipeline/stages.ts:3-50](../../web/src/pipeline/stages.ts).
- **Station builders:** locked stations come from `lockedStation`; previews get a folded station builder per stage (`quantumStageStation`, `styleStageStation`), dispatched in `integratedStation` — `web/src/pipeline/track-unreleased.ts:14-61`. Adding 4.7/4.8 previews needs a new branch there and in `track.ts`.
- **Placeholder screens:** `StageScreen.tsx` already shows a placeholder for 4.8: "Same frame as the component diagram: artifacts, execution environments, placement and communication paths, linked to the component model" — [web/src/screens/stage/StageScreen.tsx:10-14](../../web/src/screens/stage/StageScreen.tsx). `OutputViews.tsx` reserves "the component diagram and the deployment diagram" — `web/src/screens/stage/OutputViews.tsx:8`.
- **4.6 screen pattern:** 12 small files (≤ 91 lines each): `StyleStageScreen.tsx` (68 lines: compute → read → answer cards → decide), `useStyle.ts`, `DecisionPanel.tsx`, `ResultPanel.tsx`, `StyleFindings.tsx`… — `wc -l web/src/screens/12-style/*`. UI rule: one folder per screen, about 150 lines per file at most, and screens never import each other — [CLAUDE.md:114](../../CLAUDE.md).
- **KB vocabulary (read-only, outside the repo):** `~/Documents/Architecture-KB-Results/specs/ARCH_KB_PUML_PROFILE_V1_1.md` defines deployment node kinds: `node.physical_host, node.virtual_machine, node.docker_host, node.container, node.cloud_environment, node.orchestration_cluster, node.namespace, node.managed_service, node.managed_database_service, …, node.client_device, node.external_node, node.other` (lines 283-304).
  - It also defines exactly one environment frame (`environment.development|test|staging|production|local|unspecified`, lines 306-317), `artifact … <<instance-of:cmp_x>>` (lines 336-345) and relations `NETWORK(protocols=…|unknown, logical=<logical-relation-id>|unknown)` (lines 352-366).
  - All 5 KB dev cases (case-000001…000005, incl. biking2 = 000002 and mama-crm = 000003) ship a `deployment.puml` in this profile.
  - Mama-crm's reference: InDAC Physical Server ⊃ "Campaign VM — one dedicated VM per campaign" ⊃ {MaMa Campaign Runtime, Campaign Oracle Database}; Common Metadata Store; Configuration Workstation (client_device); Mandator and Partner environments (external_node); 6 NETWORK paths, mostly with protocols ftp|http|https|sftp or unknown.
  - Source: `~/Documents/Architecture-KB-Results/cases/dev/case-000003/deployment.puml`; `architecture.json` key `deployment{status:'historical_canonical_diagram_not_reaudited_in_format_migration', instances, connections}`.

### Inferences
- **Option R1 (renderer reuse), copy:** duplicate `render.ts` (79 lines) into `14-deployment/render.ts` (and `13-integration/` if it draws). Cheap, and it respects "steps don't import each other", at the cost of duplication. Allowed only if the user agrees to the extra file type, as for step 8.
- **Option R2 (renderer reuse), move:** move `renderSvg` + `graphvizAvailable` into a shared module, e.g. `src/core/plantuml.ts`. Core is described as "pure code" (README.md:257), so this needs the user's OK, and step 8's tests must keep passing. Either way, `checkRendered` needs a deployment variant: PlantUML emits `node`, `artifact` and `database` as entities with qualified names (`env.node.inst`), so the alias regex must handle nesting. Not verified.
- **Output format:** generate the 4.8 PlantUML in the KB profile subset (frame `environment.*`, `node … <<node.kind>>`, `artifact … <<instance-of:Qk>>`, `NETWORK(protocols=unknown,logical=<connector id>)`). Each DACN diagram can then be compared structurally with the 5 KB reference diagrams, and the vocabulary has an external source rather than an invented one.
- **Pipeline placement:** 4.7/4.8 fit the 4.5/4.6 "stage on an accepted revision" pattern (pipeline module + routes + preview screen), not the `run-case` child process, which only runs steps 0–8. They run on demand from the UI, one job at a time.

### Gaps
- PlantUML SVG markup for deployment diagrams (`node`, `artifact`, nested frames) and whether `class="entity"`/`data-qualified-name` appear the same way was not tested. A spike render with the repo jar is needed.
- Whether the user accepts moving `renderSvg` into `core/` (or another shared folder) was not asked.

## Q4. Concrete design options for 4.7 (System-wide integration and validation)

### Takeaway
Recommended: **Option 4.7-A** (code-derived integration model plus rule checks plus human accept/reject), optionally with **one** small LLM call from 4.7-B. It satisfies PFR-07 with traceable records, can be built in about 2–3 days, and runs on clinic even with no approved style. The full ATAM-like option 4.7-C does not fit the deadline.

### Cited Findings
- PFR-07 asks for three checks: cross-quantum interactions, shared constraints and end-to-end quality scenarios. Conflicts must be "resolved or explicitly marked as outstanding before the proposal is accepted" — report p.14–15.
- Table 4.1 output for 4.7: "An architectural proposal and a record of checks and unresolved issues"; the UI expects a "System architecture" diagram — report p.18; [web/src/pipeline/stages.ts:46-47](../../web/src/pipeline/stages.ts).
- The style knowledge already has per-pair compatibility C and checks phrased as design rules at the quantum boundary — `knowledge/style-selection/04_compatibility/compatibility_checks.json`. It also has per-style features (`distribution`, `supported_data_transfers`, `ext_central_coordinator`) — `…/style_features.csv`. 4.6 already flags `SYNC_UNDER_EDA`, `EVENTUAL_ON_ATOMIC` and `L2_STYLE_UNSUPPORTED_BY_STRUCTURE` — [src/steps/12-style/rules.ts:45-47](../../src/steps/12-style/rules.ts).
- 4.5's guard yields warnings like S69-SCOPE (characteristic mix) and a STALE recheck — [src/steps/11-quantum/contract.ts:256-276](../../src/steps/11-quantum/contract.ts); DB selection above.
- Accepted 4.3 reviews already record `openIssueIds` (e.g. `["CN1","CN2"]`) and `stopped: "limit"` — DB `9-review/reviews.json`; [src/steps/9-review/contract.ts:31-44](../../src/steps/9-review/contract.ts).

### Inferences

**Option 4.7-A — "Integration model by code, checks by rule, decision by human" (recommended baseline)**

- **Folder:** `src/steps/13-integration/`. Files: `contract.ts, rules.ts, step.ts, step.test.ts`, plus `generate.ts` (and `render.ts` per R1/R2) if it draws the system diagram. No `prompt.ts`/`normalize.ts`, like steps 8, 9 and 12. Orchestration lives in `src/pipeline/integration-run.ts` (`integrationStatus / computeIntegration / resolveFinding / decideIntegration`), modelled on `style-run.ts`.
- **Inputs:** `confirmedQuantum()` (or groups by hand); the latest 4.6 `decisions.json` and its `recommendations/<hash>.json`; `model.json` of the accepted revision; `revisionMapping`; `revisionCharacteristics` (all of them, including non-architectural); step 5 scenarios; `0-input/output.json`.
- **Records** (all IDs assigned by code):
  - `IntegratedQuantum{id:'Q1'…, componentIds, name (derived label), style: Style|'unknown', styleSource: 'approved_bundle'|'none', distribution: single_node|multiple_nodes|unknown (from style_features)}`.
  - `Connector{id:'X1'…, fromQuantum, toQuantum, mode SYNC|ASYNC|UNKNOWN, kind: call|message|shared_data|unknown (derived: SYNC→call, ASYNC→message, cross-quantum store→shared_data), relationshipIds[], edgeIds[], storeIds[], sourceRequirementIds[] (union), basis}`. One connector per (from, to, kind); the reverse direction is derived, not declared.
  - `SystemObligation{requirementId, kind: NFR|CONSTRAINT, scope: quanta[]|'system', status: assigned|unassigned|deployment (goes to 4.8)|unknown, characteristicIds[]}`.
  - `ScenarioCheck{scenarioId, quantaPath[], crossings, syncCrossings, status}`.
  - `IntegrationFinding` uses the standard Finding shape with `recordId`.
- **Rule checks** (all warning/info except the ones marked blocking):
  - `STEP13-NO-APPROVED-STYLE` (warning: 4.6 has no HUMAN_APPROVED decision, so styles are unknown and the proposal is provisional);
  - `STEP13-STALE-QUANTA` (blocking, as in 4.6);
  - `STEP13-SYNC-CYCLE` (sync cycle between quanta, via `core/graph.ts cycles`);
  - `STEP13-SHARED-STORE-ACROSS-QUANTA` (a KEEP_SHARED/UNKNOWN store used by more than one quantum);
  - `STEP13-SYNC-CHAIN` (a scenario crossing ≥ 2 sync connectors while an NFR on response time exists, e.g. clinic R3);
  - `STEP13-STYLE-PAIR-NOTE` (each L1|L2 check whose status is note/risk in `compatibility_checks.json`, quoted verbatim);
  - `STEP13-CONNECTOR-STYLE-MISMATCH` (an ASYNC connector into a quantum whose style's `supported_data_transfers` lacks implicit/explicit connectors, or a SYNC connector under event_driven);
  - `STEP13-UNASSIGNED-OBLIGATION` (an NFR/constraint mapped to no quantum and not deployment-scoped);
  - `STEP13-OPEN-QUESTION` (open/assumed questions on members, from `model.json openQuestions`);
  - `STEP13-UNKNOWN-MODE` (cross-quantum UNKNOWN edges);
  - `STEP13-NO-SOURCE-CONNECTOR` (connector with no source requirement).
- **Human review:** for each finding the reviewer either marks it "resolved by change" (which routes back: the quanta to 4.5, a style to 4.6, or the model to 4.3 step 7) or "accepted as outstanding", with a comment. Then one `HUMAN_APPROVED`/`HUMAN_REJECTED` on the integration revision. Approval with blocking findings is refused, and approval with open outstanding items is recorded as provisional. Records are append-only `decisions.json` keyed by a digest of the integration input, so a change upstream makes the decision STALE, as in 4.5.
- **Artefacts:** `13-integration/rev-<n>/{input.json, output.json, findings.json, resolutions.json, decisions.json, proposals/<hash>.json, system.puml, system.svg}`.
- **Diagram:** "System architecture", i.e. a component diagram with one `package` per quantum labelled «L2 style» or «style unknown» and connectors labelled by kind and mode. This can mostly reuse step 8's `generate.ts` logic (copied, since steps cannot import each other).
- **UI:** `web/src/screens/13-integration/`: `IntegrationStageScreen`, `useIntegration`, `QuantaConnectors` (table), `ObligationsTable`, `ScenarioChecks`, `FindingResolutions`, `IntegrationDecision`, `SystemDiagram`. Set `integrated: true` in `stages.ts` and add a station in `track-unreleased.ts`.
- **LLM calls:** none. Effort is about 2–3 days (contract + rules + tests on a clinic fixture hand-built from the DB run; pipeline module + routes; 6–8 small screens).

**Option 4.7-B — 4.7-A plus small LLM calls for judgement only**

- **(B1) Connector interaction proposal**, one call for all connectors: for each connector id (enum), choose `interaction: request_response|notification|data_feed|shared_read|unknown`, plus a `rationale` and `evidenceIds` (enum of relationship, scenario and requirement ids). The prompt names no protocol or technology, in line with ADR 0005 point 3.
- **(B2) Resolution options per finding**, mirroring ADR 0003: for each open finding id, 3 options plus a recommended one ("1"|"2"|"3"|"none"), e.g. "merge Q1 and Q2 / make edge async / accept latency risk". If the reviewer skips, the recommended option is an `assumedResolution`, never a decision.
- **Schemas:** each has one array of flat objects and at most 5 fields, within the provider subset. Record-level isolation: an unknown id is dropped with `STEP13-UNKNOWN-REF`.
- **Cost and effort:** with Kimi's 3 requests per minute this is 2 calls, roughly 20–60 s each with `low` reasoning (CLAUDE.md:97 baseline: about 19 s at low for a 51-record classification). Effort is about 4–5 days in total, including live runs (clinic × 3, mama-crm × 1 per CLAUDE.md:81-85) and gold fixtures.

**Option 4.7-C — report-style quality-scenario verification with return paths**

- Per-quantum targets and an end-to-end budget split (e.g. allocate p95 2 s across a sync chain), Gate-like criteria with cause-based return paths analogous to report Table 4.6, and AHP or weighted trade-off scoring across bundles.
- Needs new design text (none exists), new knowledge (budget models) and multi-round UI. About 7–10 days. Not feasible by 11/12, and it conflicts with "Không thêm tính năng" in week 4.

### Gaps
- No ground truth exists for "correct" integration findings on clinic or mama-crm; a hand-written gold `cases/clinic/gold/13-integration.json` would have to be authored.
- Whether a cross-quantum KEEP_SHARED store can survive the 4.5 guard at all, which would make `STEP13-SHARED-STORE-ACROSS-QUANTA` effectively dead code, needs checking against `guard.ts`/`costs.ts`. Not checked.

## Q5. Concrete design options for 4.8 (Deployment model and diagram)

### Takeaway
Recommended: **Option 4.8-B-lite**. Code derives artifacts (one per quantum, one per data-store group, external systems as external nodes) and communication paths (from 4.7 connectors). **One** small LLM call classifies deployment facts out of constraints, NFRs, step 6 `deployment` characteristics and parked `later` questions, each fact with a source requirement. A deterministic placement rule set plus a human placement form produce the deployment model. PlantUML in the KB profile is rendered by the jar and checked against the model. Code-only 4.8-A is the fallback; solver/IaC export (4.8-C) is out of scope (report §3.6).

### Cited Findings
- PFR-08 requires artifacts, execution environments, placement and communication paths, a reference check, consistency with the component model, and provisional marking — report p.15.
- §3.3.1 "must not assume that every logical component requires a separate service or server" — report p.13.
- §3.5 no product or platform "unless justified by the target system's requirements or an accepted design decision" — report p.16.
- §3.6 provisioning is not required — report p.16.
- The 4.6 assumption `QUANTUM_IS_DEPLOYMENT_UNIT` — [src/steps/12-style/step.ts:89](../../src/steps/12-style/step.ts). Style `distribution` single_node/multiple_nodes — `style_features.csv`.
- Clinic R5 "App và database chạy local; dữ liệu lịch hẹn không gửi ra ngoài" (must) and step 6 CH4 `deployment` — [cases/clinic/input.json](../../cases/clinic/input.json); [cases/clinic/gold/6-characteristics.json](../../cases/clinic/gold/6-characteristics.json).
- Mama-crm CON-002/003/004/010/011/012 (Java, Oracle, RHEL, VM per campaign, batch, Eclipse/browser) — [cases/mama-crm/input.json](../../cases/mama-crm/input.json).
- The KB reference deployment for mama-crm exists — `~/Documents/Architecture-KB-Results/cases/dev/case-000003/deployment.puml`.
- Step 1 `later` questions exist for runtime and infra and are excluded from steps 2–7 — [src/steps/1-clarify/prompt.ts:29](../../src/steps/1-clarify/prompt.ts); [src/pipeline/answers.ts:16-21](../../src/pipeline/answers.ts).
- Prompts for steps 3, 5, 6 and 7 forbid deployment and technology content, so nothing upstream proposes it — [src/steps/3-components/prompt.ts:21](../../src/steps/3-components/prompt.ts); [src/steps/7-restructure/prompt.ts:35](../../src/steps/7-restructure/prompt.ts); [src/steps/6-characteristics/prompt.ts:38](../../src/steps/6-characteristics/prompt.ts).

### Inferences

**Contract shared by all 4.8 options** (`src/steps/14-deployment/contract.ts`, flat records with code IDs):

- `DeploymentFact{id:'F1'…, requirementId, criterionIndex|null, kind: runtime|operating_system|database_product|isolation|location|data_residency|client|scaling|availability|load|none, statement (short paraphrase), appliesTo: 'system'|quantumId|storeId, basis explicit|inferred|unknown}`. This is the only place deployment knowledge enters, always with a source requirement.
- `Environment{id:'ENV1', kind: local|production|unspecified, factIds}`, as one frame per the KB profile.
- `Node{id:'N1'…, name, kind: physical_host|virtual_machine|container|client_device|external_node|managed_database_service|unknown, parentId|null, factIds[], basis}`.
- `Artifact{id:'A1'…, name, kind: deployable_unit|data_store|client_app|external, quantumId|null, componentIds[], dataIds[], nodeId|null, basis}`.
- `CommunicationPath{id:'P1'…, fromNodeId, toNodeId, connectorIds[] (4.7), relationshipIds[], protocol: 'unknown' unless a fact states one, crossesBoundary: boolean (leaves the environment), basis}`.
- `DeploymentDecision{id, decision HUMAN_APPROVED|HUMAN_REJECTED, comment, modelDigest, decidedAt}`.

**Deterministic derivations (code):**

- One `deployable_unit` artifact per quantum, with `componentIds` = members, honouring `QUANTUM_IS_DEPLOYMENT_UNIT`. This does not create one node per component, consistent with §3.3.1.
- One `data_store` artifact per KEEP_SHARED store group (stores used by the same quanta merge), keeping data ids.
- One `external` artifact on an `external_node` per `external_system` component.
- Communication paths come from 4.7 connectors projected through the artifact→node placement; same-node connectors become no path (in-process or local).
- Default placement when no fact applies: a single `unknown` node in an `unspecified` environment, with finding `STEP14-PLACEMENT-ASSUMED`. Multi-node only when the quantum's L2 style has `distribution: multiple_nodes` or an `isolation` fact exists, e.g. mama-crm CON-010 "own virtual machine".

**Rule checks** (record-level, non-blocking unless noted):

- `STEP14-COMPONENT-NOT-DEPLOYED` (a component of the accepted revision in no artifact): consistency with the component model, PQR-02;
- `STEP14-COMPONENT-IN-SEVERAL-ARTIFACTS`;
- `STEP14-UNPLACED-ARTIFACT`;
- `STEP14-DANGLING-REF` (node, artifact or connector ids);
- `STEP14-CONNECTOR-WITHOUT-PATH` (a 4.7 connector between different nodes with no path);
- `STEP14-DATA-LEAVES-ENVIRONMENT` (a path with `crossesBoundary` that carries a store or connector touching data covered by a `data_residency` fact, e.g. clinic R5);
- `STEP14-CONSTRAINT-UNRESOLVED` (a must constraint with a deployment fact not reflected in any node or artifact);
- `STEP14-FACT-WITHOUT-SOURCE`;
- `STEP14-PROVISIONAL` (placement rests on assumed answers or unknown facts);
- `STEP14-NO-NODES` (blocking: nothing to draw);
- `STEP14-RENDER-FAILED` (blocking);
- `STEP14-RENDER-MISMATCH`.

**Option 4.8-A — code plus human form only, no LLM**

- The architect enters or edits deployment facts in a form (pick a requirement, a kind and a short statement). Code derives the model and the reviewer edits placement (artifact → node, node kinds). Render, check, accept/reject.
- Pros: no LLM risk, about 2–3 days. Cons: the user has to type facts; mama-crm needs about 8 facts, clinic about 2. It also weakens the "automated platform" claim of the title.

**Option 4.8-B-lite — 4.8-A plus one LLM fact-extraction call (recommended)**

- **(B1) `deployment-facts` call.** Input: constraints, NFRs, operating conditions, step 6 characteristics with `quality ∈ {deployment, performance, scalability, availability, security, privacy}`, and parked `later` questions with their assumed answers marked as assumptions.
- Output: `facts[{requirementId: enum, kind: enum, appliesTo: enum(system + Q ids + store ids), statement: string, basis: enum}]`. That is one array and 5 fields, well within the 8-list limit.
- Prompt rules: name only what the text states (e.g. "Oracle Database" for CON-003); otherwise `unknown`. No product, cloud or protocol may be invented (§3.5, ADR 0005 point 3).
- Normalize: unknown ids are dropped with `STEP14-UNKNOWN-REF`; strange kinds become `unknown` with a warning (pattern of CLAUDE.md:73-74).
- **(B2, optional) parked questions:** re-surface parked `later` questions (e.g. clinic I7 load) on the 4.8 screen with their 3 options. Answers go to `answers.json` with requirement ids; skipped ones stay `assumedAnswer` and make dependent placements `STEP14-PROVISIONAL` (ADR 0003 semantics).
- **Placement:** stays deterministic rules plus human edits. No LLM chooses placement, which avoids instability (CLAUDE.md:97 notes 88–96 % label agreement between runs on ambiguous items).
- **Artefacts:** `14-deployment/rev-<n>/facts/{input,request,raw,normalized,output,findings}.json` + `attempts.jsonl` (via `withScratch`), then `model.json, findings.json, deployment.puml, deployment.svg, placements.json (human edits, append-only), decisions.json`.
- **UI:** `web/src/screens/14-deployment/`: `DeploymentStageScreen`, `useDeployment`, `FactsTable` (accept or edit each fact), `PlacementEditor`, `DeploymentDiagram`, `DeploymentFindings`, `DeploymentDecision`, `LaterQuestions`. This is the final "Deployment diagram" station; `OutputViews.tsx` then shows both diagrams.
- **Effort:** about 3–4 days, including the renderer spike, the gold for clinic, the live run clinic × 3 + mama-crm × 1, and the screens.

**Option 4.8-C — constraint solver placement plus IaC export**

- A small CSP over nodes and artifacts (co-location from KEEP_SHARED, isolation from facts, resource budgets) plus `docker-compose.yml`/TOSCA export, and per-campaign replication for mama-crm (CON-010).
- Export of runnable infrastructure is explicitly not required (§3.6), resource budgets are null in all three inputs, and the effort is at least 6 days. Not recommended; could be listed as future work.

**Expected outputs on the cases (for gold and measurement):**

- **Clinic:** ENV1 `local` (from R5); N1 one host node (`unknown` kind, or `physical_host` if the reviewer chooses); artifacts A1 Q1 unit and A2 Q2 unit. With k = 2 in the DB run: A3 data store for D1+D2 (KEEP_SHARED, used only by Q1), plus D3–D5 splittable stores. No external node and no path leaving the environment, so R5 is satisfied. R3 p95 is recorded as a performance fact; it cannot be verified (§3.6).
- **Mama-crm:** facts from CON-002/003/004/010/011/012 and NFR-SEC-001. Expect a per-campaign VM node holding the runtime unit(s) and an Oracle data-store artifact, a configuration client node (CON-012), and external nodes for Mandator/Partner if the model has them as `external_system` (the reference model does: `ext_mandator`, `ext_partner`). Compare with the KB `deployment.puml` above.

### Gaps
- No deployment gold exists in `cases/*/gold/`. Clinic's expected deployment model would be hand-written, and its plausibility rests on R5 alone.
- The KB mama-crm deployment references logical ids (`cmp_campaign_runtime`, `dat_campaign_oracle`) that are not in `cases/mama-crm/reference/model.json` (whose components are `cmp_import_handler`, `cmp_export_handler`, `cmp_configuration`, …). Comparison must therefore be at node-kind and external-node level, not by artifact id.
- How Kimi K3 or Claude behave on fact extraction for 13 + 19 constraint/NFR records is unmeasured. CLAUDE.md:97 suggests structure is not the risk but borderline labels vary.

## Q6. How to measure 4.7/4.8 on clinic and mama-crm, and what effort fits the deadline?

### Takeaway
Use the repo's existing measurement style: per-rule finding counts, traceability shares, stability over 3 runs and cost per call. Add a structural comparison against the KB's reference `deployment.puml` for the KB dev cases. Within about 6 days, 4.7-A plus 4.8-B-lite (about 5–6 days) is the most that fits, and it still collides with the "week 4: measure and write Chapter 5" rule. A safer cut is 4.7-A (lean) plus 4.8-A/B1 with clinic-only live runs.

### Cited Findings
- Measurement list: coverage, unsupported edges, seeded-gap recall, question precision, stability (3 runs), cost — [CLAUDE.md:168-175](../../CLAUDE.md). The "done when" item 5 asks for a table on 5–8 cases — [CLAUDE.md:34](../../CLAUDE.md).
- `pnpm eval:stability` reports coverage, unsupported edges, label shares, grouping stability and cost from stored fresh runs — [README.md:60-61, 203-210](../../README.md). The biking2 benchmark used two blind LLM judges plus a reference architecture — [README.md:187-201](../../README.md).
- The KB provides 5 dev cases, each with `deployment.puml`; three are not yet cases in the repo (case-000001 Heldenhelfer, 000004 geOrchestra Gateway, 000005 NFDI4Earth) — `ls ~/Documents/Architecture-KB-Results/cases/dev`; `head -2 */deployment.puml`.
- The KB is read-only and its reference architecture is "để so sánh, không phải đáp án" — [CLAUDE.md:25](../../CLAUDE.md).
- **Calibration of velocity** (with agent assistance):
  - `src/steps/12-style` was first committed 12-02 22:10 and last 12-03 23:26 (7 commits).
  - `src/steps/11-quantum` ran 12-03 15:56 → 23:24 (7 commits); `web/src/screens/11-quantum` 12-03 23:42 → 23:49.
  - 11-quantum plus 12-style total 5,762 lines of TS.
  - Both were *ports* of existing designs: the Quantum Studio code and the Python engine with parity fixtures (ADR 0006; README.md:212-244).
  - 71 commits since 2026-12-01.
  - Source: `git log` queries.
- Step 1 live-test discipline: each LLM step runs clinic × 3 and mama-crm × 1 before it counts as done (CLAUDE.md:36, 81-85). Rate limit 3 requests per minute (CLAUDE.md:99).

### Inferences

**Metrics for 4.7 (from stored runs, no extra LLM):**

- (a) connector traceability: share of connectors with ≥ 1 source requirement (analogue of "unsupported edges");
- (b) obligation coverage: share of NFRs and constraints assigned to a quantum, the system or 4.8;
- (c) findings per rule ID per case;
- (d) human outcome: findings accepted as outstanding vs resolved, approve/reject;
- (e) agreement with 4.6 flags (e.g. does `STEP13-CONNECTOR-STYLE-MISMATCH` coincide with `STEP12-SYNC-UNDER-EDA`);
- (f) cost (0 calls for 4.7-A, 2 for B).

**Metrics for 4.8:**

- (a) consistency: components deployed exactly once. This should be 100 % by construction; report it as a check of PQR-02.
- (b) deployment-decision traceability: share of nodes, artifacts and paths with `basis: explicit` and a fact id, vs `inferred`/`unknown` (PQR-01).
- (c) constraint satisfaction: share of deployment-relevant must constraints reflected in the model without a `STEP14-CONSTRAINT-UNRESOLVED` finding. Clinic: R5 means 1 of 1 expected; mama-crm: CON-002/003/004/010/011/012.
- (d) fact-extraction precision and recall against a hand label of which constraints and NFRs are deployment facts. Clinic has 5 requirements, mama-crm 51; the hand-labelled file goes under `gold/14-deployment.labels.json`, in the style of `gold/1-clarify.labels.json`.
- (e) stability: Jaccard of the fact sets (requirementId, kind) over 3 fresh runs.
- (f) structural comparison with the KB reference for mama-crm and biking2: node-kind multiset overlap, external-node recall, presence of a database artifact, environment kind. The KB diagrams describe the *documented* deployment, so report it as "agreement", not accuracy (CLAUDE.md:25; README.md:436-437).
- (g) cost: 1 call (B1), plus tokens and seconds from `attempts.jsonl`.
- (h) render success and `STEP14-RENDER-MISMATCH` count.

**Effort plan for the remaining days (05/12 → 11/12):**

- Day 0.5: ADR 0007 (4.7 + 4.8, one page) and the CLAUDE.md scope line. Spike: render one hand-written KB-profile deployment PlantUML with `tools/plantuml.jar` and inspect the SVG for entity and link markers.
- Days 1–2: `13-integration` (4.7-A): contract, rules, tests on a clinic fixture built from DB run `2026-12-03T06-52-12-853Z` (k = 2, INCOMPATIBLE style, so the `STEP13-NO-APPROVED-STYLE` path gets exercised), then `integration-run.ts`, routes and 5–6 screens.
- Days 3–4: `14-deployment` (4.8-B-lite): contract, derivations, rules, generate/render, the facts LLM call (live clinic × 3, mama-crm × 1), the placement form, the diagram screen.
- Days 5–6: run 4.4 → 4.8 on mama-crm, and biking2 if time allows (both currently lack an accepted revision); fill the metrics table; Chapter 5 text.
- **Total:** about 5.5 days with no slack, which contradicts CLAUDE.md:164.
- **Lower-risk cut:** 4.7-A without the system diagram (tables only, about 1.5 days) plus 4.8-A with the B1 call only if time remains (about 2.5 days). That leaves about 2 days for measurement and writing.
- **Risks:**
  - (1) 4.6 yields INCOMPATIBLE on clinic, and probably elsewhere, so styles are mostly `unknown`; 4.7's style checks then rarely fire.
  - (2) mama-crm and biking2 must first pass 4.4–4.6 (human steps), which takes calendar time.
  - (3) PlantUML deployment markup differs from component markup, so `checkRendered` must be rewritten.
  - (4) A step that cannot import `8-render` means duplicated code or a user decision on a shared module.

### Gaps
- There is no prior thresholds file for "pass" per stage; CLAUDE.md lists it under "Chưa chốt" ("Bộ 5–8 case đánh giá và ngưỡng 'đạt' cho từng bước").
- The effort figures are estimates extrapolated from commit timestamps of 4.5/4.6, which were ports with existing reference code. 4.7/4.8 have no reference implementation, so they could take longer.
- Whether the thesis committee expects runtime validation of NFRs (e.g. p95) from the deployment model is not stated. §3.6 says such claims "require an executable system and a defined experiment", so it is presumably not expected.
