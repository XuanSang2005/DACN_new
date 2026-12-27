import { join } from 'node:path';
import type { Finding } from '../../contracts/finding.js';
import { writeArtefact } from '../../core/artefacts.js';
import type { ReasoningEffort } from '../../llm/config.js';
import { callStructured, type StructuredCall, type StructuredResult, type Usage } from '../../llm/structured.js';
import {
  buildCountSchema, buildPartitionSchema, buildSurfacesSchema, type CountRecord, evidenceIds, type LlmPartition, type QuantumContext,
  quantumLabels, type SurfacesContext, type SurfacesRecord,
} from './contract.js';
import { acceptability, canonicalGroups, groupKey, inputOrderGroups, syncClusters } from './costs.js';
import { signals, validateCountProposals } from './count.js';
import { normalizeCountAnswer, normalizePartitionCandidate, type NormalizedPartition, normalizeSurfaces } from './normalize.js';
import { buildCountMessages, buildPartitionMessages, buildSurfacesMessages, FOCI } from './prompt.js';
import { finding, RULES } from './rules.js';
import { closure, partitionIssues } from './solver.js';

export type { CountRecord, LlmPartition, QuantumContext, QuantumRequirement, SurfacesContext, SurfacesRecord } from './contract.js';

// The three LLM calls of stage 4.5 (ADR 0006 point 5). Everything else in the stage is code (solver.ts,
// count.ts, guard.ts). Neither function throws on a provider failure: the failed call's findings are
// returned (LLM-* rules, blocking) with what is left, so the pipeline goes on with the solver alone.
//
// Artefacts, under `options.artefactDir`:
//   partitions/input.json, partitions/output.json, partitions/findings.json
//   partitions/focus-<n>/{request,raw,normalized,output,findings}.json + attempts.jsonl (one call per focus)
//   count/{input,request,raw,normalized,output,findings}.json + attempts.jsonl
//   surfaces/{input,request,raw,normalized,output,findings}.json + attempts.jsonl

const STEP = '11-quantum';
/** Studio makes up to 5 calls and stops after 3 distinct valid partitions; here one call for each of the first 3 foci. */
export const PARTITION_FOCI = FOCI.slice(0, 3);

export interface QuantumLlmOptions {
  /** Where this round's artefacts go; each call gets its own sub-directory. */
  artefactDir: string;
  /** Distinguishes repeated runs of the same prompt in the cache. */
  sample?: number;
  reasoningEffort?: ReasoningEffort;
  /** Passed to the wrapper; false forces new calls (measurements). */
  useCache?: boolean;
}

/** Test seam only. */
export interface QuantumLlmDeps {
  callStructured: typeof callStructured;
}

/** One callStructured call, as the other steps record it. */
export interface CallUsage {
  /** Call name, e.g. `partitions-focus-1`, `count`. */
  name: string;
  ok: boolean;
  usage: Usage;
  latencyMs: number;
  /** HTTP calls made; 0 for a cache hit. */
  attempts: number;
  cached: boolean;
}

/** Bell number B(n): how many partitions n components have (capped; only small n matter here). */
function partitionCount(n: number): number {
  let row = [1];
  for (let i = 1; i < n && row.at(-1)! < 1e6; i++) {
    const next = [row.at(-1)!];
    for (const x of row) next.push(next.at(-1)! + x);
    row = next;
  }
  return row.at(-1)!;
}

function caller(options: QuantumLlmOptions, deps: Partial<QuantumLlmDeps>, usage: CallUsage[]) {
  const call = deps.callStructured ?? callStructured;
  // The server makes these calls in its own process, so each action counts its own: LLM_MAX_CALLS limits one action, not the server's life.
  const budget = { used: 0 };
  return async (name: string, schema: StructuredCall['schema'], messages: StructuredCall['messages'], artefactDir: string): Promise<StructuredResult> => {
    const response = await call({
      step: STEP,
      name,
      schema,
      messages,
      artefactDir,
      ...(options.sample === undefined ? {} : { sample: options.sample }),
      ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }),
      ...(options.useCache === undefined ? {} : { useCache: options.useCache }),
    }, { budget });
    usage.push({ name, ok: response.ok, usage: response.usage, latencyMs: response.latencyMs, attempts: response.attempts, cached: response.cached });
    return response;
  };
}

const skipped = (path: string, message: string): Finding => finding(RULES.LLM_SKIPPED, 'info', path, message);

/**
 * Partition proposals: one call per exploration focus (the first 3 of Studio's), each asking for one
 * partition and given the partitions already kept, to avoid. A candidate is kept when its assignments give
 * every component exactly once, no hard constraint is broken and it repeats no earlier proposal
 * (`partitionIssues`); otherwise it is dropped with STEP11-PARTITION-DROPPED. A failed call loses only its
 * own candidate. Skipped (no call) with one component or when no partition can satisfy the hard constraints.
 * Returns only kept proposals (ids `LLM-<nn>`, numbered over every candidate returned), so `combine` reports
 * nothing more for them.
 */
export async function proposePartitions(
  ctx: QuantumContext, options: QuantumLlmOptions, deps: Partial<QuantumLlmDeps> = {},
): Promise<{ proposals: LlmPartition[]; findings: Finding[]; usage: CallUsage[] }> {
  const dir = join(options.artefactDir, 'partitions');
  const { problem } = ctx;
  const findings: Finding[] = [];
  const usage: CallUsage[] = [];
  const proposals: LlmPartition[] = [];
  writeArtefact(dir, 'input.json', ctx);
  const finish = () => {
    writeArtefact(dir, 'output.json', { proposals, calls: usage.length });
    writeArtefact(dir, 'findings.json', findings);
    return { proposals, findings, usage };
  };

  const n = problem.components.length;
  if (n < 2) {
    findings.push(skipped('/partitions', 'One component has only one partition; no partition call is made.'));
    return finish();
  }
  if (closure(problem).conflict) {
    findings.push(skipped('/partitions', 'No partition satisfies the hard constraints (a KEEP_APART pair is forced together); no partition call is made.'));
    return finish();
  }

  const units = syncClusters(problem);
  const clusterIds = units.map((_, i) => `S${i + 1}`);
  if (units.length < 2) {
    findings.push(skipped('/partitions', 'Every component is in one SYNC cluster; the only partition that cuts no SYNC is one quantum, so no partition call is made.'));
    return finish();
  }
  const where = new Map(units.flatMap((cl, i) => cl.map((c) => [c, i] as const)));
  const torn = problem.keepApart.find((r) => where.get(r.left) === where.get(r.right));
  if (torn) {
    findings.push(skipped('/partitions', `KEEP_APART ${torn.left}–${torn.right} lies inside one SYNC cluster, so every partition cuts SYNC; no partition call is made. Change a SYNC edge to ASYNC or drop the rule.`));
    return finish();
  }
  const componentIds = problem.components.map((c) => c.id);
  const known = { componentIds, evidenceIds: evidenceIds(ctx), clusters: Object.fromEntries(units.map((cl, i) => [clusterIds[i]!, cl])) };
  const schema = buildPartitionSchema(clusterIds, quantumLabels(units.length), known.evidenceIds);
  const ask = caller(options, deps, usage);
  const possible = partitionCount(units.length);
  const seen = new Set<string>();
  const avoid: string[][][] = [];
  let next = 1;

  for (const [i, focus] of PARTITION_FOCI.entries()) {
    const name = `focus-${i + 1}`;
    if (seen.size >= possible) {
      findings.push(skipped(`/partitions/${name}`, `All ${possible} partitions of ${units.length} SYNC clusters are already proposed; no call for focus ${i + 1}.`));
      break;
    }
    const callDir = join(dir, name);
    const response = await ask(`partitions-${name}`, schema, buildPartitionMessages(ctx, focus, avoid), callDir);
    const own: Finding[] = [...response.findings];
    const normalized: (NormalizedPartition & { id: string })[] = [];
    const kept: LlmPartition[] = [];
    if (response.ok) {
      const rows = response.data?.candidates;
      if (!Array.isArray(rows)) own.push(finding(RULES.PARTITION_DROPPED, 'warning', `/partitions/${name}/candidates`, 'The answer has no candidates list.'));
      else rows.forEach((raw, j) => {
        const id = `LLM-${String(next++).padStart(2, '0')}`;
        const path = `/partitions/${name}/candidates/${j}`;
        const p = normalizePartitionCandidate(raw, known);
        normalized.push({ id, ...p });
        if (p.droppedEvidence.length) {
          own.push(finding(RULES.PARTITION_EVIDENCE_DROPPED, 'warning', `${path}/evidenceIds`, `LLM partition ${id} cites ids that are not in the input; dropped: ${p.droppedEvidence.join(', ')}.`, id));
        }
        const issues = [...p.issues, ...partitionIssues(problem, p.groups)];
        const key = groupKey(p.groups);
        if (!issues.length && seen.has(key)) issues.push('Repeats the partition of an earlier proposal.');
        if (issues.length) {
          own.push(finding(RULES.PARTITION_DROPPED, 'warning', path, `LLM partition ${id} is not kept: ${issues.join('; ')}`, id));
          return;
        }
        seen.add(key);
        avoid.push(canonicalGroups(p.groups));
        const verdict = acceptability(problem, p.groups, ctx.preferences);
        if (!verdict.acceptable) {
          const why = verdict.violations.filter((v) => v.unacceptable).map((v) => `${v.kind} ${v.subject}`).join('; ');
          own.push(finding(RULES.PARTITION_UNACCEPTABLE, 'warning', path, `LLM partition ${id} is kept but unacceptable: ${why}.`, id));
        }
        kept.push({ id, groups: inputOrderGroups(problem, p.groups), title: p.title, rationale: p.rationale, tradeoff: p.tradeoff, evidenceIds: p.evidenceIds });
      });
    }
    writeArtefact(callDir, 'normalized.json', { candidates: normalized });
    writeArtefact(callDir, 'output.json', { focus, proposals: kept });
    writeArtefact(callDir, 'findings.json', own);
    findings.push(...own);
    proposals.push(...kept);
  }
  return finish();
}

/**
 * Count proposals: one call asking for 2–4 different quantum counts citing the Chapter 4 rules; normalize
 * reads the count strings, then `validateCountProposals` drops bad rows and guards each count. Returns a
 * null record when the call fails (its findings say why); with one component no call is made and the record
 * has the signals and no proposal.
 */
export async function proposeCounts(
  ctx: QuantumContext & { leaderCount: number }, options: QuantumLlmOptions, deps: Partial<QuantumLlmDeps> = {},
): Promise<{ record: CountRecord | null; findings: Finding[]; usage: CallUsage[] }> {
  const dir = join(options.artefactDir, 'count');
  const { problem } = ctx;
  const usage: CallUsage[] = [];
  writeArtefact(dir, 'input.json', ctx);
  const finish = (record: CountRecord | null, findings: Finding[]) => {
    writeArtefact(dir, 'output.json', record);
    writeArtefact(dir, 'findings.json', findings);
    return { record, findings, usage };
  };

  if (problem.components.length < 2) {
    return finish({ proposals: [], signals: signals(problem) }, [skipped('/count', 'One component can only be one quantum; no count call is made.')]);
  }
  const evidence = evidenceIds(ctx);
  const ask = caller(options, deps, usage);
  const response = await ask('count', buildCountSchema(problem.components.length, evidence), buildCountMessages(ctx), dir);
  if (!response.ok) return finish(null, [...response.findings]);
  const normalized = normalizeCountAnswer(response.data, { evidenceIds: evidence });
  writeArtefact(dir, 'normalized.json', normalized);
  const { record, findings } = validateCountProposals(problem, normalized, ctx.requirements.map((r) => r.id));
  return finish(record, [...response.findings, ...findings]);
}

/**
 * Surfaces: one call listing the user interfaces (web, mobile, admin, public API, CLI, device) with what each
 * manages and which components it calls, and what each data store manages with its owner, writers and readers.
 * Normalize drops bad records and references with findings. Code then derives, per interface, the characteristic
 * labels of the components it calls (what splitting it off would touch), its SYNC calls, and whether it could be
 * its own quantum without cutting a SYNC call: true only with at least one call and none SYNC or UNKNOWN, false
 * with a SYNC call, null otherwise (no call, or a call of UNKNOWN mode: no basis for a split, as in the rest of
 * the stage). Returns a null record when the call fails.
 */
export async function proposeSurfaces(
  ctx: SurfacesContext, options: QuantumLlmOptions, deps: Partial<QuantumLlmDeps> = {},
): Promise<{ record: SurfacesRecord | null; findings: Finding[]; usage: CallUsage[] }> {
  const dir = join(options.artefactDir, 'surfaces');
  const { problem } = ctx;
  const usage: CallUsage[] = [];
  writeArtefact(dir, 'input.json', ctx);
  const finish = (record: SurfacesRecord | null, findings: Finding[]) => {
    writeArtefact(dir, 'output.json', record);
    writeArtefact(dir, 'findings.json', findings);
    return { record, findings, usage };
  };
  const componentIds = problem.components.map((c) => c.id);
  const storeIds = problem.stores.map((s) => s.id);
  const evidence = evidenceIds(ctx);
  const ask = caller(options, deps, usage);
  const response = await ask('surfaces', buildSurfacesSchema(componentIds, storeIds, ctx.actors, evidence), buildSurfacesMessages(ctx), dir);
  if (!response.ok) return finish(null, [...response.findings]);
  // Only an id that is a requirement's and nothing else's proves a statement: one shared with a component, dependency or store does not.
  const structural = new Set([...componentIds, ...storeIds, ...problem.edges.map((e) => e.id)]);
  const requirementIds = ctx.requirements.map((r) => r.id).filter((id) => !structural.has(id));
  const { record, findings } = normalizeSurfaces(
    response.data, { componentIds, storeIds, actors: ctx.actors, evidenceIds: evidence, requirementIds },
    new Map(problem.stores.map((s) => [s.id, s.members])), new Map(problem.stores.map((s) => [s.id, s.name])),
  );
  writeArtefact(dir, 'normalized.json', record);
  for (const ui of record.interfaces) {
    ui.characteristics = [...new Set(ui.calls.flatMap((c) => problem.labels[c.componentId] ?? []))].sort();
    ui.syncCalls = ui.calls.filter((c) => c.mode === 'SYNC').length;
    const known = ui.calls.length > 0 && ui.calls.every((c) => c.mode !== 'UNKNOWN');
    ui.separable = ui.syncCalls > 0 ? false : known ? true : null;
  }
  return finish(record, [...response.findings, ...findings]);
}
