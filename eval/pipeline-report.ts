import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { currentRevision, passesUpTo, revisionMapping } from '../src/pipeline/revision-artefacts.js';
import { openRunStore } from '../src/store/pg-run-store.js';
import { runOf, type RunHandle } from '../src/store/run-store.js';
import { type ClarifyGold, clarifyGold, type PipelineArtefacts, type PipelineMetrics, pipelineMetrics } from './pipeline-metrics.js';

// pnpm tsx eval/pipeline-report.ts <case>/<run id> [<case>/<run id> ...]
// Reads runs carried through stages 4.2–4.8 (pnpm run-case, then eval/pipeline-carry.ts) from the run store,
// prints a Markdown table with one column per run, and writes it with the metrics as JSON to
// out/eval/pipeline/<timestamp>/{report.md,metrics.json}. No LLM call.
// The runs have to be named: runs of different versions of the code do not compare, so none are taken for granted.

const ROOT = new URL('../', import.meta.url);
const USAGE = 'Usage: pnpm tsx eval/pipeline-report.ts <case>/<run id> [<case>/<run id> ...]';

export async function load(run: RunHandle): Promise<PipelineArtefacts> {
  const revision = await currentRevision(run);
  const rev = revision ?? 0;
  const q = `11-quantum/rev-${rev}`;
  const selection = await run.json(`${q}/selection.json`);
  const rounds = (await run.json<{ rounds?: unknown[] }>(`${q}/rounds.json`))?.rounds?.length ?? 0;
  const round = selection?.round ?? (rounds || 1);
  // Read as {} when it is not there, which would count as no requirement mapped; a baseline (eval/baseline.ts) has none.
  const finalMapping = revision === null ? null : await revisionMapping(run, revision);
  // The passes of the loop; a revision the reviewer made later (ADR 0023) is none of them.
  const passes = (await passesUpTo(run, rev)).filter((p) => p.source.startsWith('7-restructure/'));
  const cached = (await run.ending('raw.json')).filter((a) => a.kind === 'json' && (a.value as { cached?: unknown })?.cached === true).map((a) => a.path);
  return {
    caseName: run.caseName,
    runId: run.runId,
    summary: await run.summary(),
    input: await run.json('0-input/output.json'),
    clarify: await run.json('1-clarify/output.json'),
    workflows: await run.json('2-workflows/output.json'),
    mapping: await run.json('4-mapping/output.json'),
    finalMapping: finalMapping?.mappings ? finalMapping : null,
    model: await run.json('model.json'),
    passes: Array.from({ length: rev + 1 }, (_, n) => passes.find((p) => p.on === n)?.output ?? null),
    reviews: await run.json('9-review/reviews.json'),
    quantum: {
      rounds,
      proposal: await run.json(`${q}/proposal.json`),
      analysis: await run.json(`${q}/round-${round}/analysis.json`),
      options: await run.json(`${q}/round-${round}/options.json`),
      selection,
    },
    style: { output: await run.json(`12-style/rev-${rev}/output.json`), decisions: await run.json(`12-style/rev-${rev}/decisions.json`) },
    integration: {
      output: await run.json(`13-integration/rev-${rev}/output.json`),
      findings: await run.json(`13-integration/rev-${rev}/findings.json`),
      decisions: await run.json(`13-integration/rev-${rev}/decisions.json`),
    },
    deployment: {
      state: await run.json(`14-deployment/rev-${rev}/state.json`),
      model: await run.json(`14-deployment/rev-${rev}/model.json`),
      findings: await run.json(`14-deployment/rev-${rev}/findings.json`),
      decisions: await run.json(`14-deployment/rev-${rev}/decisions.json`),
    },
    carry: await run.json('eval/carry.json'),
    cachedRaw: cached,
    attempts: (await run.ending('attempts.jsonl')).flatMap((a) => (a.kind === 'text' ? [a.value] : [])),
  };
}

export function goldOf(caseName: string): ClarifyGold | null {
  const file = fileURLToPath(new URL(`cases/${caseName}/gold/1-clarify.json`, ROOT));
  return existsSync(file) ? clarifyGold(JSON.parse(readFileSync(file, 'utf8'))) : null;
}

// ------------------------------------------------------------------ formatting

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '–' : `${Math.round(v * 100)} %`);
const dist = (c: Record<string, number> | null | undefined) =>
  !c || Object.keys(c).length === 0 ? '–' : Object.entries(c).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k, n]) => `${k} ${n}`).join(' · ');
export const num = (v: number | null | undefined) => (v === null || v === undefined ? '–' : String(v));
const thousands = (tokens: number) => `${Math.round(tokens / 1000)}k`;
type Coverage = NonNullable<PipelineMetrics['coverageFinal']>['criteria'];
const coverage = (c: Coverage | undefined, systemWide = false) =>
  !c ? '–' : c.targets === 0 ? 'none in input' : `${pct(c.coveredShare)} · ${c.partial}${systemWide ? ` · ${c.systemWide}` : ''} · ${pct(c.mappedShare)}`;
const cost = (m: PipelineMetrics, stage: string) => {
  const c = m.cost[stage];
  if (!c || c.calls === 0) return '–';
  return `${c.calls}${c.cached ? ` (${c.cached} replayed)` : ''} · ${thousands(c.tokens)} · ${Math.round(c.seconds)} s`;
};

// Cells that eval/compare.ts shows too.
/** Goes after every figure that rests on expectations nobody has confirmed. */
export const draftMark = (gold: { draft: boolean }) => (gold.draft ? ' (draft gold)' : '');
/** `7`, `4, 4`, `7 (open)`: how many components each dependency cycle has, and whether the loop left one unanswered. */
export const cycleSizes = (m: PipelineMetrics) => `${m.model?.cycles.join(', ') || '–'}${m.loop?.openCycles ? ' (open)' : ''}`;
/** `20 → 11 → 2`: the issues step 7 was given in each pass, then those left open. */
export const issuesPerPass = (m: PipelineMetrics) => (m.loop ? [...m.loop.issuesPerPass, m.loop.open].join(' → ') : '–');
/** `layered (Δ0.006)`: the style of the first bundle and its lead in B; it says when that is a ranking without a recommendation (ADR 0021). */
export const topStyle = (m: PipelineMetrics) => (m.style?.top
  ? `${m.style.top}${m.style.lead === null ? '' : ` (Δ${m.style.lead.toFixed(3)})`}${m.style.state === 'NOT_ENOUGH_EVIDENCE' ? ' (not enough evidence)' : ''}` : '–');
export const oneLabelDecides = (m: PipelineMetrics) => {
  const s = m.quantum?.labelSensitivity;
  return s ? `${s.changes.length > 0 ? 'yes' : 'no'} (${s.changes.length} of ${s.checked})` : '–';
};

export const ROWS: [string, (m: PipelineMetrics) => string][] = [
  ['Run id', (m) => `\`${m.runId}\``],
  ['Requirements FR / NFR / constraints', (m) => (m.requirements ? `${m.requirements.fr} / ${m.requirements.nfr} / ${m.requirements.constraints}` : '–')],
  ['Acceptance criteria', (m) => num(m.requirements?.acceptanceCriteria)],
  ['4.2 issues / questions to the Solution Architect', (m) => (m.questions ? `${m.questions.issues} / ${m.questions.questions}` : '–')],
  ['4.2 questions by need', (m) => dist(m.questions?.neededBy)],
  ['4.2 gold: must-raise hit · questions on what the input says', (m) => (m.questions?.gold ? `${m.questions.gold.mustRaiseHit}/${m.questions.gold.mustRaise} · ${m.questions.gold.alreadyInInputAsked}${draftMark(m.questions.gold)}` : 'no gold')],
  ['Acceptance criteria after step 4: covered · partial · mapped', (m) => coverage(m.coverageStep4?.criteria)],
  ['Acceptance criteria, final revision: covered · partial · mapped', (m) => coverage(m.coverageFinal?.criteria)],
  ['Requirements, final revision: covered · partial · system-wide · mapped', (m) => coverage(m.coverageFinal?.requirements, true)],
  ['Components (+ external systems) · responsibilities', (m) => (m.model ? `${m.model.components} (+${m.model.externalSystems}) · ${m.model.responsibilities}` : '–')],
  ['Largest component, responsibilities', (m) => (m.model?.largestComponent ? `${m.model.largestComponent.responsibilities} (${m.model.largestComponent.name})` : '–')],
  ['Relationships · without source requirement', (m) => (m.model ? `${m.model.relationships} · ${m.model.unsupportedRelationships} (${pct(m.model.unsupportedShare)})` : '–')],
  ['Dependency cycles, components in each', cycleSizes],
  ['Relationship basis', (m) => dist(m.model?.relationshipBasis)],
  ['`unknown` share (responsibilities + relationships)', (m) => pct(m.model?.unknownShare)],
  ['Final revision · loop stop · open issues · open questions', (m) => (m.model ? `${m.model.revision} · ${m.model.stopped} · ${m.model.openIssues} · ${m.model.openQuestions}` : '–')],
  ['Issues given to step 7 in each pass → left open, cycles apart', issuesPerPass],
  ['Relationship modes', (m) => dist(m.model?.modes)],
  ['Data policies (step 2)', (m) => dist(m.dataPolicy)],
  ['4.4 Human Review (scripted)', (m) => (m.review ? `${m.review.decision} rev ${m.review.revision}` : '–')],
  ['4.5 components · edges · stores', (m) => (m.quantum ? `${m.quantum.components} · ${m.quantum.edges} · ${m.quantum.stores}` : '–')],
  ['4.5 search · feasible · frontier', (m) => (m.quantum ? `${m.quantum.searchStatus} · ${num(m.quantum.feasible)} · ${m.quantum.frontier}` : '–')],
  ['4.5 LLM partitions proposed · valid · agreeing (leader?)', (m) => {
    const p = m.quantum?.llmPartitions;
    return p ? `${p.proposed} · ${p.valid} · ${p.agreeing} (${p.agreesWithLeader ? 'yes' : 'no'})` : '–';
  }],
  ['4.5 LLM count proposals · capped by guard', (m) => (m.quantum ? `${m.quantum.countProposals.join(', ') || '–'} · ${m.quantum.guardCapped}` : '–')],
  ['4.5 confirmed quanta (option, guard)', (m) => (m.quantum?.confirmed ? `${m.quantum.confirmed.k} (${m.quantum.confirmed.option ?? 'leader'}, ${m.quantum.confirmed.guard})` : '–')],
  ['4.5 one label decides the number of quanta (labels that do, of those checked)', oneLabelDecides],
  ['4.6 state · top L1 (Δ of B to the second) · required cards', (m) => (m.style ? `${m.style.state} · ${topStyle(m)} · ${m.style.requiredCards}` : '–')],
  ['4.6 decision (scripted)', (m) => (m.style?.decision ? `${m.style.decision.decision}${m.style.decision.l1 ? ` ${m.style.decision.l1}` : ''}` : '–')],
  ['4.7 connectors', (m) => (m.integration ? `${m.integration.connectors} (${dist(m.integration.connectorKinds)})` : '–')],
  ['4.7 findings by family', (m) => dist(m.integration?.findingsByFamily)],
  ['4.7 findings by severity', (m) => dist(m.integration?.findingsBySeverity)],
  ['4.7 reflexion convergent · divergent · absent', (m) => (m.integration ? `${m.integration.reflexion.convergent} · ${m.integration.reflexion.divergent} · ${m.integration.reflexion.absent}` : '–')],
  ['4.7 obligations · placed (assigned or deployment)', (m) => (m.integration ? `${m.integration.obligations} · ${pct(m.integration.obligationCoverage)} (${dist(m.integration.obligationStatus)})` : '–')],
  ['4.7 decision (scripted)', (m) => (m.integration?.decision ? `${m.integration.decision.decision}${m.integration.decision.provisional ? ' (provisional)' : ''}` : '–')],
  ['4.8 facts by kind', (m) => (m.deployment ? `${m.deployment.facts}: ${dist(m.deployment.factKinds)}` : '–')],
  ['4.8 fact basis', (m) => dist(m.deployment?.factBasis)],
  ['4.8 nodes · artifacts · paths', (m) => (m.deployment ? `${m.deployment.nodes} · ${m.deployment.artifacts} · ${m.deployment.paths}` : '–')],
  ['4.8 node kinds', (m) => dist(m.deployment?.nodeKinds)],
  ['4.8 findings by rule', (m) => dist(m.deployment?.findingsByRule)],
  ['4.8 explicit nodes · explicit deployments', (m) => (m.deployment ? `${pct(m.deployment.explicitNodes)} · ${pct(m.deployment.explicitDeployments)}` : '–')],
  ['4.8 decision (scripted)', (m) => (m.deployment?.decision ? `${m.deployment.decision.decision}${m.deployment.decision.provisional ? ' (provisional)' : ''}` : '–')],
  ['Stages refused', (m) => m.stages.filter((s) => !s.ok).map((s) => s.stage).join(', ') || (m.stages.length ? 'none' : 'not carried')],
  ['LLM 4.2: calls · tokens · seconds', (m) => cost(m, '4.2')],
  ['LLM 4.3 (steps 2–7)', (m) => cost(m, '4.3')],
  ['LLM 4.5 (partitions, count)', (m) => cost(m, '4.5')],
  ['LLM 4.8 (facts)', (m) => cost(m, '4.8')],
  ['LLM total', (m) => cost(m, 'total')],
  ['LLM tokens in · out, every HTTP call', (m) => (m.calls.calls ? `${thousands(m.calls.promptTokens)} · ${thousands(m.calls.completionTokens)}` : '–')],
];

export function toTable(metrics: PipelineMetrics[]): string {
  const cell = (s: string) => s.replaceAll('|', '\\|');
  const head = `| | ${metrics.map((m) => `\`${m.caseName}\``).join(' | ')} |`;
  const rule = `|---|${metrics.map(() => ':---:').join('|')}|`;
  return [head, rule, ...ROWS.map(([label, f]) => `| ${label} | ${metrics.map((m) => cell(f(m))).join(' | ')} |`)].join('\n');
}

async function main(): Promise<number> {
  const ids = process.argv.slice(2).map((s) => s.split('/') as [string, string]);
  if (ids.length === 0 || ids.some((parts) => parts.length !== 2 || parts.includes(''))) {
    console.error(USAGE);
    return 2;
  }
  process.chdir(fileURLToPath(ROOT));
  const store = await openRunStore();
  const metrics: PipelineMetrics[] = [];
  try {
    for (const [caseName, runId] of ids) {
      const run = runOf(store, caseName, runId);
      if (!(await run.exists())) {
        console.error(`No run ${caseName}/${runId}; left out.`);
        continue;
      }
      metrics.push(pipelineMetrics(await load(run), goldOf(caseName)));
    }
  } finally {
    await store.close();
  }
  if (metrics.length === 0) return 1;
  const notes = metrics.flatMap((m) => m.stages.filter((s) => !s.ok).map((s) => `- \`${m.caseName}\` ${s.stage}: ${s.note}`));
  const md = [toTable(metrics), ...(notes.length ? ['', 'Refused stages:', '', ...notes] : [])].join('\n');
  console.log(md);
  const dir = fileURLToPath(new URL(`out/eval/pipeline/${new Date().toISOString().replace(/[:.]/g, '-')}/`, ROOT));
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}report.md`, md + '\n');
  writeFileSync(`${dir}metrics.json`, JSON.stringify(metrics, null, 2) + '\n');
  console.log(`\n${dir}report.md`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = await main();
