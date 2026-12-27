import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import type { Finding } from '../../contracts/finding.js';
import {
  DEFAULT_PREFERENCES, evidenceIds, type ISO25010, type QuantumContext, type QuantumProblem, type QuantumRequirement, type SurfacesContext,
} from './contract.js';
import { acceptability, syncClusters } from './costs.js';
import { threeOptions } from './count.js';
import { verifyPartition } from './guard.js';
import { normalizeProblem } from './normalize.js';
import { fixture, toPrefs, toProblem } from './parity-fixtures.js';
import { analyze, combine, partitionIssues } from './solver.js';
import { type CallUsage, proposeCounts, proposePartitions, proposeSurfaces } from './step.js';

// Stage 4.5's three LLM calls against the real provider: 1 count call + 1 surfaces call on clinic, and 3 partition
// calls on Studio's ticket example. The partition call assigns SYNC clusters, and clinic's components form one
// cluster, so on clinic no partition call is made (test A checks that); the ticket example has four clusters and one
// dependency of UNKNOWN mode. It comes from the parity fixture, which carries no requirement text.
// Run with `LIVE_LLM=1 pnpm vitest run src/steps/11-quantum`. Artefacts go to out/live/11-quantum/<timestamp>/clinic/.
// Every call is new (useCache: false) and runs at reasoning effort `low`, whatever LLM_REASONING_EFFORT says.
//
// The problem is built from the clinic gold files as ADR 0006 point 2 says: components of model.json except
// external systems; edges from its relationships with their mode (a known mode without a source requirement is
// UNKNOWN); stores = step 2 data on the components holding an operation that reads or writes it, keep_shared
// taken as confirmed KEEP_SHARED; labels = step 6 architectural characteristics as "<ISO> · <id>". The ISO table
// below is this test's own; the pipeline owns the real one.

const ROOT = new URL('../../../', import.meta.url);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const artefactDir = fileURLToPath(new URL(`out/live/11-quantum/${stamp}/clinic`, ROOT));
const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`cases/${path}`, ROOT), 'utf8'));

const ISO: Record<string, ISO25010> = {
  performance: 'Performance efficiency', scalability: 'Flexibility', availability: 'Reliability', reliability: 'Reliability',
  security: 'Security', privacy: 'Security', data_integrity: 'Reliability', auditability: 'Security', modifiability: 'Maintainability',
  testability: 'Maintainability', simplicity: 'Maintainability', interoperability: 'Compatibility', deployment: 'Flexibility',
};

function clinicContext(): QuantumContext {
  const model = readJson('clinic/gold/model.json');
  const analysis = readJson('clinic/gold/2-workflows.json').analysis;
  const step3 = readJson('clinic/gold/3-components.json').output.components;
  const characteristics = readJson('clinic/gold/6-characteristics.json').output.characteristics;
  const mapping = readJson('clinic/gold/4-mapping.json').output.mappings;
  const input = readJson('clinic/input.json');

  const components = model.components.filter((c: any) => c.kind !== 'external_system').map((c: any) => ({ id: c.id, name: c.name }));
  const kept = new Set(components.map((c: { id: string }) => c.id));
  const edges = model.relationships.filter((r: any) => kept.has(r.from) && kept.has(r.to)).map((r: any, i: number) => ({
    id: `E${i + 1}`, source: r.from, target: r.to, weight: 1, localTransaction: false, basis: r.rationale ?? r.capability,
    mode: r.mode === 'sync' && r.sourceRequirementIds.length ? 'SYNC' : r.mode === 'async' && r.sourceRequirementIds.length ? 'ASYNC' : 'UNKNOWN',
  }));
  const holder = new Map<string, string>();
  for (const c of step3) for (const op of c.operationIds) if (!holder.has(op)) holder.set(op, c.id);
  const stores = analysis.data.flatMap((d: any) => {
    const members = [...new Set([...d.readBy, ...d.writtenBy].map((op: string) => holder.get(op)).filter((c): c is string => !!c && kept.has(c)))];
    return members.length ? [{ id: d.id, name: d.name, members, policy: d.policy === 'keep_shared' ? 'KEEP_SHARED' : 'SPLITTABLE', weight: 1, basis: d.policyReason ?? '' }] : [];
  });
  const labels: Record<string, string[]> = {};
  for (const ch of characteristics) {
    if (!ch.architectural || !ISO[ch.quality]) continue;
    for (const c of ch.componentIds) if (kept.has(c)) (labels[c] ??= []).push(`${ISO[ch.quality]} · ${ch.id}`);
  }
  const { problem, findings } = normalizeProblem({ components, edges, stores, keepApart: [], labels });
  expect(findings).toEqual([]);

  const kinds = [['functional_requirements', 'FR'], ['non_functional_requirements', 'NFR'], ['constraints', 'CONSTRAINT']] as const;
  const requirements: QuantumRequirement[] = kinds.flatMap(([key, kind]) => input[key].map((r: any) => ({
    id: r.id, kind, text: r.text,
    componentIds: [...new Set(mapping.filter((m: any) => m.target.requirementId === r.id).flatMap((m: any) => m.componentIds))] as string[],
  })));
  return { problem, requirements, preferences: DEFAULT_PREFERENCES, ranking: 'SYNC_FIRST', previousRound: null };
}

const options = { artefactDir, reasoningEffort: 'low' as const, useCache: false };
const usages: CallUsage[] = [];
const allFindings: Finding[] = [];
const notes: string[] = [];

afterAll(() => {
  console.table(usages.map((u) => ({
    call: u.name, ok: u.ok, attempts: u.attempts, prompt: u.usage.promptTokens, completion: u.usage.completionTokens,
    reasoning: u.usage.reasoningTokens, ms: u.latencyMs,
  })));
  console.log(notes.join('\n'));
  const notable = allFindings.filter((f) => f.severity !== 'info');
  if (notable.length) console.log(`Findings:\n${JSON.stringify(notable, null, 2)}`);
});

describe('11-quantum (live)', { timeout: 15 * 60_000 }, () => {
  const ctx = clinicContext();
  const problem: QuantumProblem = ctx.problem;
  const solver = analyze(problem, ctx.preferences, ctx.ranking);
  const leaderCount = solver.ranked[0]!.k;

  it('A. clinic: one SYNC cluster, so no partition call is made and the reason is recorded', async () => {
    notes.push(`problem: ${JSON.stringify(problem)}`);
    notes.push(`solver leader: ${solver.ranked[0]!.id} ${JSON.stringify(solver.ranked[0]!.groups)} vector ${solver.ranked[0]!.vector}`);
    expect(syncClusters(problem).length).toBe(1);
    const result = await proposePartitions(ctx, options);
    allFindings.push(...result.findings);
    expect(result.usage).toEqual([]);
    expect(result.proposals).toEqual([]);
    expect(result.findings.map((f) => [f.ruleId, f.severity])).toEqual([['STEP11-LLM-SKIPPED', 'info']]);
  });

  it('A2. ticket example: partition proposals as SYNC cluster assignments, one call per focus, none cuts SYNC', async () => {
    const f = fixture('ticket_unknown_create_route');
    const ticket: QuantumContext = {
      problem: toProblem(f.input.architecture), requirements: [], preferences: toPrefs(f.preferences), ranking: 'SYNC_FIRST', previousRound: null,
    };
    const clusters = syncClusters(ticket.problem);
    expect(clusters.length).toBeGreaterThan(1);
    notes.push(`ticket SYNC clusters: ${JSON.stringify(clusters)}`);
    const result = await proposePartitions(ticket, { ...options, artefactDir: artefactDir.replace(/clinic$/, 'ticket_unknown_create_route') });
    usages.push(...result.usage);
    allFindings.push(...result.findings);
    expect(result.usage.length).toBe(3);
    for (const p of result.proposals) {
      expect(partitionIssues(ticket.problem, p.groups)).toEqual([]);
      const verdict = acceptability(ticket.problem, p.groups, ticket.preferences);
      expect(verdict.violations.filter((v) => v.kind === 'SYNC_CUT')).toEqual([]);
      notes.push(`${p.id} ${JSON.stringify(p.groups)} | acceptable ${verdict.acceptable} ${verdict.violations.map((v) => `${v.kind} ${v.subject}`).join('; ') || '-'} | ${p.title} | ${p.rationale} | ${p.tradeoff} | evidence ${p.evidenceIds.join(',')}`);
    }
    const ticketSolver = analyze(ticket.problem, ticket.preferences, ticket.ranking);
    const combined = combine(ticket.problem, ticket.preferences, ticket.ranking, ticketSolver, result.proposals);
    notes.push(`combine: ${JSON.stringify(combined.summary)}`);
    expect(result.findings.filter((f) => f.severity === 'blocking')).toEqual([]);
  });

  it('B. clinic: count proposals, guarded, and options A/B/C', async () => {
    const result = await proposeCounts({ ...ctx, leaderCount }, options);
    usages.push(...result.usage);
    allFindings.push(...result.findings);
    expect(result.findings.filter((f) => f.severity === 'blocking')).toEqual([]);
    expect(result.record).not.toBeNull();
    const record = result.record!;
    notes.push(`signals: ${JSON.stringify(record.signals)}`);
    for (const p of record.proposals) {
      notes.push(`k=${p.llmCount} → guard ${p.guardedCount}: ${p.guardReason}\n  rationale: ${p.rationale}\n  checks: ${p.checks.join(' | ') || '-'}\n${p.criteria.map((c) => `  ${c.ruleId} [${c.evidenceIds.join(',')}] ${c.assessment}`).join('\n')}`);
    }
    expect(record.proposals.length).toBeGreaterThanOrEqual(1);
    const names = Object.fromEntries(problem.components.map((c) => [c.id, c.name]));
    const optionsABC = threeOptions(problem, record, ctx.preferences, names, ctx.ranking, leaderCount);
    for (const o of optionsABC) {
      const guard = verifyPartition(problem, o.groups, ctx.preferences, optionsABC, o.option);
      notes.push(`option ${o.option}: k=${o.k} ${JSON.stringify(o.groups)} score ${o.score} guardOk ${o.guardOk} sources ${o.sources.join('; ')} | guard ${guard.status} ${guard.warnings.join(' | ')}`);
    }
  });

  it('C. clinic: user interfaces and store duties, every kept reference real, explicit only with a requirement', async () => {
    const actors: string[] = readJson('clinic/input.json').actors;
    const componentIds = problem.components.map((c) => c.id);
    const purposes = Object.fromEntries(readJson('clinic/gold/model.json').components
      .filter((c: any) => componentIds.includes(c.id)).map((c: any) => [c.id, c.purpose ?? '']));
    const surfacesCtx: SurfacesContext = { ...ctx, actors, purposes };
    const result = await proposeSurfaces(surfacesCtx, options);
    usages.push(...result.usage);
    allFindings.push(...result.findings);
    expect(result.usage.length).toBe(1);
    expect(result.findings.filter((f) => f.severity === 'blocking')).toEqual([]);
    for (const f of result.findings) expect(f.ruleId).toMatch(/^(STEP11|LLM)-[A-Z0-9-]+$/);
    expect(result.record).not.toBeNull();
    const record = result.record!;
    const storeIds = problem.stores.map((s) => s.id);
    const requirementIds = ctx.requirements.map((r) => r.id);
    const evidence = evidenceIds(ctx);
    const within = (ids: readonly string[], known: readonly string[]) => expect(ids.filter((id) => !known.includes(id))).toEqual([]);

    for (const ui of record.interfaces) {
      expect(ui.id).toMatch(/^UI-\d+$/);
      expect(ui.name).not.toBe('');
      within(ui.actors, actors);
      within(ui.calls.map((c) => c.componentId), componentIds);
      within(ui.evidenceIds, evidence);
      if (ui.basis === 'explicit') expect(ui.evidenceIds.some((e) => requirementIds.includes(e)), `${ui.id} is explicit`).toBe(true);
      const unknown = ui.calls.filter((c) => c.mode === 'UNKNOWN').length;
      expect(ui.syncCalls).toBe(ui.calls.filter((c) => c.mode === 'SYNC').length);
      expect(ui.separable).toBe(ui.syncCalls > 0 ? false : ui.calls.length > 0 && unknown === 0 ? true : null);
      notes.push(`${ui.id} ${ui.kind} "${ui.name}" ${ui.basis} | actors ${ui.actors.join(', ') || '-'} | calls ${ui.calls.map((c) => `${c.componentId}:${c.mode}`).join(', ') || '-'} | separable ${ui.separable} | touches ${ui.characteristics.join('; ') || '-'} | evidence ${ui.evidenceIds.join(',') || '-'}\n  ${ui.purpose}\n  manages: ${ui.manages.join('; ')}`);
    }
    for (const s of record.stores) {
      within([s.storeId], storeIds);
      within([...(s.ownerComponentId === null ? [] : [s.ownerComponentId]), ...s.writerIds, ...s.readerIds], componentIds);
      within(s.evidenceIds, evidence);
      notes.push(`${s.storeId} "${s.name}" owner ${s.ownerComponentId ?? 'not known'} | writes ${s.writerIds.join(', ') || '-'} | reads ${s.readerIds.join(', ') || '-'} | evidence ${s.evidenceIds.join(',') || '-'} | issues ${s.issues.join(' ') || '-'}\n  ${s.manages}\n  entities: ${s.entities.join('; ')}`);
    }
    expect([...record.stores.map((s) => s.storeId), ...record.undescribedStores].sort()).toEqual([...storeIds].sort());
    notes.push(`surfaces: ${record.interfaces.length} interfaces (${record.interfaces.filter((i) => i.basis === 'explicit').length} explicit), ${record.stores.length} stores described, not described: ${record.undescribedStores.join(', ') || '-'}`);
  });
});
