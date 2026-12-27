import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { CharacteristicsOutput } from '../../contracts/characteristics.js';
import type { AnsweredClarification } from '../../contracts/clarification.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE } from '../../contracts/glossary.js';
import { ComponentsOutput } from '../../contracts/components.js';
import type { Basis } from '../../contracts/model.js';
import { Finding } from '../../contracts/finding.js';
import { SystemInput } from '../../contracts/input.js';
import { InteractionsOutput } from '../../contracts/interactions.js';
import { MappingOutput } from '../../contracts/mapping.js';
import { ChangeRecord, RestructuredModel, RestructureOutput } from '../../contracts/restructure.js';
import { WorkflowAnalysis } from '../../contracts/workflows.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredResult } from '../../llm/structured.js';
import { buildPatchSchema, buildRemapSchema, NEW_KEYS, PATCH_LISTS } from './contract.js';
import { normalizeChange, normalizeMapping, normalizePatch } from './normalize.js';
import { buildPatchMessages, buildRemapMessages, changeLines } from './prompt.js';
import { RULES } from './rules.js';
import { collectIssues, restructure } from './step.js';

const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`../../../cases/${path}`, import.meta.url), 'utf8'));
const clinic = SystemInput.parse(readJson('clinic/input.json'));
const mamaCrm = SystemInput.parse(readJson('mama-crm/input.json'));
const answered: AnsweredClarification[] = readJson('clinic/answers.json').answers;
const analysis = WorkflowAnalysis.parse(readJson('clinic/gold/2-workflows.json').analysis);
const components = ComponentsOutput.parse(readJson('clinic/gold/3-components.json').output).components;
const mapping = MappingOutput.parse(readJson('clinic/gold/4-mapping.json').output);
const interactions = InteractionsOutput.parse(readJson('clinic/gold/5-interactions.json').output);
const characteristics = CharacteristicsOutput.parse(readJson('clinic/gold/6-characteristics.json').output);
const model: RestructuredModel = { revision: 0, components, relationships: interactions.relationships };
const gold = RestructureOutput.parse(readJson('clinic/gold/7-restructure.json').output);
const goldAnswers = readJson('clinic/gold/7-restructure.answers.json');

const USAGE = { promptTokens: 100, completionTokens: 40, totalTokens: 140, reasoningTokens: 25, cachedTokens: null };
const ISSUE_IDS = ['CN1', 'S3', 'S4', 'M4'];
const EMPTY = Object.fromEntries(PATCH_LISTS.map((l) => [l, []])) as unknown as Record<(typeof PATCH_LISTS)[number], unknown[]>;
const patch = (lists: Partial<Record<(typeof PATCH_LISTS)[number], unknown[]>>) => ({ ...EMPTY, ...lists });
const addResp = (o: Record<string, unknown> = {}) => ({ componentId: 'C1', text: 'Chỉ bệnh nhân hủy lịch của mình.', requirementIds: ['R2'], basis: 'explicit', reason: 'Solution Architect trả lời.', issueIds: ['CN1'], ...o });
const decline = (issueId: string) => ({ issueId, reason: 'Solution Architect phải quyết.' });
const declineAll = () => ['S3', 'S4', 'M4'].map(decline);

type Entry = Record<string, unknown> | 'fail';
type Script = Partial<Record<'patch' | 'remap', Entry>>;

function fakeLlm(script: Script = {}, options: { findings?: Finding[] } = {}) {
  const calls: StructuredCall[] = [];
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    calls.push(call);
    const entry = script[call.name as 'patch' | 'remap'] ?? goldAnswers[call.name];
    if (entry === 'fail') return { ok: false, findings: [{ ruleId: 'LLM-TIMEOUT', severity: 'blocking', path: '', message: 'Timed out.' }], usage: USAGE, latencyMs: 5, attempts: 1, cached: false };
    return { ok: true, data: entry, findings: options.findings ?? [], usage: USAGE, latencyMs: 5, attempts: 1, cached: false };
  };
  return { calls, deps: { callStructured } };
}

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'restructure-'));
});

const byRule = (findings: Finding[], ruleId: string) => findings.filter((f) => f.ruleId === ruleId);
const readOut = (name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
const run = (script: Script = {}, extra: Record<string, unknown> = {}, fakeOptions: { findings?: Finding[] } = {}) => {
  const fake = fakeLlm(script, fakeOptions);
  return restructure(clinic, analysis, model, mapping, interactions, characteristics, { answered, artefactDir: dir, ...extra }, fake.deps).then((result) => ({ result, calls: fake.calls }));
};
const comp = (m: RestructuredModel, id: string) => m.components.find((c) => c.id === id);

// ---------------------------------------------------------------------------
describe('contracts/restructure.ts', () => {
  it('the gold output parses; revision is a non-negative integer; extra fields are rejected', () => {
    expect(RestructureOutput.safeParse(gold).success).toBe(true);
    expect(RestructuredModel.safeParse({ ...model, revision: -1 }).success).toBe(false);
    expect(RestructuredModel.safeParse({ ...model, revision: 0.5 }).success).toBe(false);
    expect(ChangeRecord.safeParse({ ...gold.changes[0], extra: 1 }).success).toBe(false);
  });

  it('imports only zod and contracts', () => {
    const text = readFileSync(new URL('../../contracts/restructure.ts', import.meta.url), 'utf8');
    expect([...text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]).sort()).toEqual(['./components.js', './interactions.js', './mapping.js', 'zod']);
  });
});

// ---------------------------------------------------------------------------
describe('collectIssues', () => {
  it('clinic: the concern, the two open scenarios and the partial mapping, with their own ids', () => {
    const issues = collectIssues(model, mapping, interactions, characteristics);
    expect(issues.map((i) => [i.id, i.source])).toEqual([
      ['CN1', 'concern'],
      ['S3', 'scenario'],
      ['S4', 'scenario'],
      ['M4', 'mapping'],
    ]);
    expect(issues[3]!.text).toContain('R2 is partial');
  });

  it('a mapping issue settled earlier with the same id and text is left out; a changed one or a concern is not', () => {
    const m4 = collectIssues(model, mapping, interactions, characteristics).find((i) => i.id === 'M4')!;
    const settled = (o: Partial<{ issueId: string; source: 'mapping' | 'concern'; issueText: string }>) => [{ issueId: 'M4', source: 'mapping' as const, issueText: m4.text, decision: 'decline' as const, reason: 'r', question: null, ...o }];
    expect(collectIssues(model, mapping, interactions, characteristics, settled({})).map((i) => i.id)).toEqual(['CN1', 'S3', 'S4']);
    // Run mama-crm 04-59-49: the remap reworded the uncovered sentence of a declined mapping; it is still the same issue.
    expect(collectIssues(model, mapping, interactions, characteristics, settled({ issueText: 'R2 is partial: câu khác.' })).map((i) => i.id)).not.toContain('M4');
    expect(collectIssues(model, mapping, interactions, characteristics, settled({ issueText: 'R2 is not_covered: khác.' })).map((i) => i.id)).toContain('M4');
    // Concern ids are renumbered every pass, so a settled concern is not matched by id; steps 5-6 are told instead.
    expect(collectIssues(model, mapping, interactions, characteristics, settled({ issueId: 'CN1', source: 'concern', issueText: interactions.concerns[0] ? `${interactions.concerns[0].kind}: ${interactions.concerns[0].description}` : 'x' })).map((i) => i.id)).toContain('CN1');
  });

  it('a target covered by nobody says so, whatever step called it', () => {
    const none = { ...mapping, mappings: mapping.mappings.map((m) => (m.id === 'M4' ? { ...m, status: 'unknown' as const, primaryResponsibilityIds: [], supportingResponsibilityIds: [], uncovered: null } : m)) };
    expect(collectIssues(model, none, interactions, characteristics).find((i) => i.id === 'M4')!.text).toBe('R2 is unknown: no responsibility is named for it, so it is not known whether the model states it');
  });

  it('a proposal becomes an issue naming the components', () => {
    const withProposal = { ...characteristics, proposals: [{ id: 'P1', componentId: 'C3', operationIds: ['OP4'], targetComponentId: null, characteristicIds: ['CH3'], reason: 'Khác nhu cầu.', benefit: 'Tách tải.', tradeoffs: [], assumptions: [] }] };
    const issue = collectIssues(model, mapping, interactions, withProposal).find((i) => i.id === 'P1')!;
    expect(issue).toMatchObject({ source: 'proposal' });
    expect(issue.text).toContain('Tra cứu dữ liệu');
    expect(issue.text).toContain('a new component');
  });

  it('mama-crm recorded fixtures leave no issue', () => {
    const mamaModel = { revision: 0, components: ComponentsOutput.parse(readJson('mama-crm/gold/3-components.json').output).components, relationships: [] };
    const issues = collectIssues(
      mamaModel,
      MappingOutput.parse(readJson('mama-crm/gold/4-mapping.json').output),
      InteractionsOutput.parse(readJson('mama-crm/gold/5-interactions.json').output),
      CharacteristicsOutput.parse(readJson('mama-crm/gold/6-characteristics.json').output),
    );
    expect(issues).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
describe('contract.ts', () => {
  const ids = { componentIds: ['C1', 'C2', 'C3'], operationIds: ['OP1', 'OP2'], responsibilityIds: ['C1.R1'], relationshipIds: ['REL1', 'REL2'], requirementIds: ['R1', 'R2'], issueIds: ISSUE_IDS };

  it('patch provider schema: every list, new keys offered where a component is named', () => {
    const p = (toProviderSchema(buildPatchSchema(ids)) as any).properties;
    expect(Object.keys(p)).toEqual([...PATCH_LISTS]);
    expect(p.newComponents.items.properties.key.enum).toEqual([...NEW_KEYS]);
    // One list moves operations and responsibilities; code tells them apart by id.
    expect(p.moves.items.properties.id.enum).toEqual(['OP1', 'OP2', 'C1.R1']);
    expect(p.moves.items.properties.toComponentId.enum).toEqual(['C1', 'C2', 'C3', ...NEW_KEYS]);
    expect(p.dropRelationships.items.properties.relationshipId.enum).toEqual(['REL1', 'REL2']);
    expect(p.declined.items.required).toEqual(['issueId', 'reason', 'question']);
    expect(p.updateRationales.items.properties.componentId.enum).toEqual(['C1', 'C2', 'C3']);
    expect(p.removeComponents).toBeUndefined();
    expect(Object.keys(p)).toHaveLength(8);
    expect(p.mergeResponsibilities.items.properties.responsibilityId.enum).toEqual(['C1.R1']);
    expect(p.mergeResponsibilities.items.properties.intoResponsibilityId.enum).toEqual(['C1.R1']);
    // The merged sentence takes the place of a reason: one field more and Claude may refuse the grammar (see PATCH_LISTS).
    expect(p.mergeResponsibilities.items.required).toEqual(['responsibilityId', 'intoResponsibilityId', 'text', 'issueIds']);
    expect(PATCH_LISTS.reduce((n, list) => n + p[list].items.required.length, 0)).toBe(38);
    expect(p.addRelationships.items.properties.basis.enum).toEqual(['explicit', 'inferred', 'unknown']);
    // No mode on an added relationship: Claude refuses the grammar with it (ADR 0005); normalize gives unknown.
    expect(p.addRelationships.items.properties.mode).toBeUndefined();
    expect(p.addRelationships.items.required).not.toContain('mode');
    expect(p.declined.items.properties.issueId.enum).toEqual(ISSUE_IDS);
    expect(p.addResponsibilities.items.properties.issueIds.items.enum).toEqual(ISSUE_IDS);
  });

  it('an empty catalog gets a placeholder so the schema stays valid', () => {
    expect(() => toProviderSchema(buildPatchSchema({ ...ids, responsibilityIds: [] }))).not.toThrow();
  });

  it('remap provider schema as in step 4', () => {
    const item = (toProviderSchema(buildRemapSchema(['R2', 'R2#1'], ['C1.R1'])) as any).properties.mappings.items;
    expect(item.properties.target.enum).toEqual(['R2', 'R2#1']);
    expect(item.properties.status.enum).toEqual(['covered', 'partial', 'not_covered', 'system_wide']);
  });
});

// ---------------------------------------------------------------------------
describe('prompt.ts', () => {
  const issues = collectIssues(model, mapping, interactions, characteristics);
  const p = buildPatchMessages(clinic, { answered }, analysis, model, issues);
  const r = buildRemapMessages(clinic, { answered }, analysis, gold.model, ['R2', 'R2#1']);
  const headingsOf = (text: string) => text.split('\n').filter((l) => l.startsWith('## '));

  it('assumed answers: own section right after the Solution Architect answers, and the rule in the system prompt', () => {
    const assumed: AnsweredClarification[] = [{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'Nhân viên phòng khám tạo slot.' }];
    const heading = `## ${ASSUMED_ANSWERS_TITLE}`;
    for (const m of [buildPatchMessages(clinic, { answered, assumed }, analysis, model, issues), buildRemapMessages(clinic, { answered, assumed }, analysis, gold.model, ['R2', 'R2#1'])]) {
      const headings = m[1]!.content.split('\n').filter((l) => l.startsWith('## '));
      expect(headings[headings.indexOf('## Questions already answered by the Solution Architect') + 1]).toBe(heading);
      expect(m[1]!.content).toContain(`${heading}\n1. [R1] Question: Ai tạo slot khám?`);
    }
    expect(p[0]!.content).toContain(ASSUMED_ANSWERS_RULE.basis);
    expect(r[0]!.content).toContain(ASSUMED_ANSWERS_RULE.plain);
    for (const m of [p, r]) expect(m[1]!.content).not.toContain(heading);
  });

  it('headings in order, Output language last', () => {
    const base = ['## Context', '## Actors', '## Functional requirements', '## Non-functional requirements', '## Constraints', '## Operating conditions', '## Questions already answered by the Solution Architect'];
    expect(headingsOf(p[1]!.content)).toEqual([...base, '## Operations', '## Components', '## Dependencies', '## Settled in earlier passes', '## Changed in earlier passes', '## Open issues', '## Output language']);
    expect(headingsOf(r[1]!.content)).toEqual([...base, '## Components', '## Targets to map now', '## Output language']);
  });

  it('the patch message shows responsibilities, dependencies and every issue with its id', () => {
    const user = p[1]!.content;
    for (const c of components) for (const resp of c.responsibilities) expect(user).toContain(`[${resp.id}] ${resp.text}`);
    expect(user).toContain('- [REL1] Tra cứu dữ liệu (C3) depends on Kiểm soát truy cập (C2)');
    for (const i of issues) expect(user).toContain(`- [${i.id}] (${i.source}) ${i.text}`);
  });

  it('every kind of change is said in plain words; declines and rationales are said elsewhere', () => {
    const after: RestructuredModel = { ...model, revision: 1, components: [...model.components, { id: 'C4', name: 'Thông báo', kind: 'component', purpose: 'p', responsibilities: [], boundaryRationale: null, operationIds: [] }], relationships: model.relationships.slice(1) };
    const change = (kind: ChangeRecord['kind'], ...subjectIds: string[]): ChangeRecord => ({ id: 'CHG1', kind, subjectIds, reason: 'vì thế', issueIds: ['CN1'] });
    const rel1 = `the dependency of Tra cứu dữ liệu on Kiểm soát truy cập for "${model.relationships[0]!.capability}"`;
    expect(changeLines([
      change('add_component', 'C4'), change('move_operation', 'OP1', 'C4', 'C1'), change('move_responsibility', 'C1.R1', 'C4', 'C1'), change('merge_responsibility', 'C1.R2', 'C2.R1', 'C1', 'C2'),
      change('remove_component', 'C2'), change('drop_relationship', 'REL1', 'C3', 'C2'), change('update_rationale', 'C1'), change('decline', 'CN1'), change('ask_ba', 'CN1'),
    ], model, after, analysis)).toEqual([
      'added the component Thông báo (why: vì thế)',
      `moved the operation ${analysis.operations[0]!.name} to Thông báo (why: vì thế)`,
      `moved to Thông báo: "${model.components[0]!.responsibilities[0]!.text}" (why: vì thế)`,
      'vì thế',
      'removed the component Kiểm soát truy cập, left empty',
      `dropped ${rel1} (why: vì thế)`,
    ]);
  });

  it('what earlier passes changed is listed for the next one', () => {
    const lines = ['added to Quản lý lịch hẹn: "Từ chối hủy lịch chưa xác nhận." (why: Kịch bản hủy còn hở.)'];
    expect(buildPatchMessages(clinic, { answered }, analysis, model, issues, [], lines)[1]!.content).toContain(`## Changed in earlier passes\n- ${lines[0]}\n`);
    expect(p[1]!.content).toContain('## Changed in earlier passes\n(none)\n');
  });

  it('the remap message shows the revised responsibilities and only the asked targets', () => {
    const user = r[1]!.content;
    expect(user).toContain('[C1.R5]');
    expect(user).toContain('## Targets to map now\n- R2\n- R2#1\n');
  });

  it('system prompts name every list and the core rules', () => {
    for (const list of PATCH_LISTS) expect(p[0]!.content).toContain(list);
    for (const word of ['smallest', 'issueIds', 'removed by code', 'merge them', 'do not invent']) expect(p[0]!.content).toContain(word);
    // mama-crm run 2026-11-18T18-19-57-953Z: business gaps became responsibilities, a decline came back as a change,
    // added responsibilities duplicated existing ones, and dependencies only ever grew.
    for (const word of ['write one question for the Solution Architect in `question`', 'Never answer a missing business fact with a responsibility', 'Settled in earlier passes', 'check them all first', 'does not by itself make one component depend on another', 'dropRelationships']) {
      expect(p[0]!.content).toContain(word);
    }
    // clinic runs of 2026-12-07: pass 1 merged away the refusal pass 0 had added, and an explicit rule went into an inferred one.
    for (const word of ['still states every obligation of both', 'give each of them the same `text`', 'Never merge a responsibility whose basis is `unknown` with one whose basis is not', 'Changed in earlier passes']) expect(p[0]!.content).toContain(word);
    expect(p[0]!.content).not.toContain('removeComponents');
    for (const word of ['covered', 'partial', 'not_covered', 'system_wide', 'uncovered']) expect(r[0]!.content).toContain(word);
  });
});

// ---------------------------------------------------------------------------
describe('normalize.ts', () => {
  const known = { componentIds: ['C1', 'C2', 'C3', ...NEW_KEYS], operationIds: ['OP1'], responsibilityIds: ['C1.R1'], relationshipIds: ['REL1'], requirementIds: ['R2'], issueIds: ISSUE_IDS };

  it('trims, spells ids, folds basis, lists issue and requirement ids', () => {
    expect(normalizeChange('addResponsibilities', addResp({ componentId: ' c1 ', text: ' t ', requirementIds: 'r2', basis: 'Explicit', issueIds: ['cn1', 'CN1'] }), known)).toEqual(addResp({ text: 't' }));
    expect(normalizeChange('moves', { id: 'op1', toComponentId: 'n1', reason: 'r', issueIds: null }, known)).toEqual({ id: 'OP1', toComponentId: 'N1', reason: 'r', issueIds: [] });
    expect(normalizeChange('moves', { id: 'c1.r1', toComponentId: 'C2', reason: 'r', issueIds: [] }, known)).toMatchObject({ id: 'C1.R1' });
    expect(normalizeChange('dropRelationships', { relationshipId: ' rel1 ', reason: 'r', issueIds: 'CN1' }, known)).toEqual({ relationshipId: 'REL1', reason: 'r', issueIds: ['CN1'] });
  });

  it('a basis outside the three becomes unknown with a mark; a bad kind is left for the rules', () => {
    expect(normalizeChange('addRelationships', { from: 'C1', to: 'C2', capability: 'c', requirementIds: [], basis: 'guess', rationale: 'r', issueIds: [] }, known)).toMatchObject({ basis: 'unknown', replaced: { basis: 'guess' } });
    expect(normalizeChange('newComponents', { key: 'N1', name: 'n', kind: 'service', purpose: 'p', boundaryRationale: 'b', reason: 'r', issueIds: [] }, known)).toMatchObject({ kind: 'service' });
  });

  it('addRelationships mode: folded; an odd value becomes unknown with a mark; missing or null is unknown', () => {
    const addRel = (o: Record<string, unknown> = {}) => ({ from: 'C1', to: 'C2', capability: 'c', requirementIds: [], basis: 'inferred', mode: 'sync', rationale: 'r', issueIds: [], ...o });
    expect(normalizeChange('addRelationships', addRel({ mode: ' ASYNC ' }), known)).toEqual(addRel({ mode: 'async' }));
    expect(normalizeChange('addRelationships', addRel({ mode: 'later' }), known)).toEqual({ ...addRel({ mode: 'unknown' }), replaced: { mode: 'later' } });
    const { mode: _mode, ...missing } = addRel();
    expect(normalizeChange('addRelationships', missing, known)).toEqual(addRel({ mode: 'unknown' }));
    expect(normalizeChange('addRelationships', addRel({ mode: null }), known)).toEqual(addRel({ mode: 'unknown' }));
    expect(normalizeChange('addResponsibilities', addResp(), known)).not.toHaveProperty('mode');
  });

  it('declined has no issueIds list; a missing or null question is empty; a raw replaced key is dropped; non-records pass', () => {
    expect(normalizeChange('declined', { issueId: 'm4', reason: ' r ', replaced: 1 }, known)).toEqual({ issueId: 'M4', reason: 'r', question: '' });
    expect(normalizeChange('declined', { issueId: 'M4', reason: 'r', question: 'null' }, known)).toMatchObject({ question: '' });
    expect(normalizeChange('declined', { issueId: 'M4', reason: 'r', question: ' Ai quyết? ' }, known)).toMatchObject({ question: 'Ai quyết?' });
    expect(normalizeChange('declined', 'x', known)).toBe('x');
  });

  it('normalizePatch: a missing or non-array list is null', () => {
    const out = normalizePatch({ declined: [decline('S3')], newComponents: 'x' }, known);
    expect(out.declined).toEqual([{ ...decline('S3'), question: '' }]);
    expect(out.newComponents).toBeNull();
    expect(out.moves).toBeNull();
  });

  it('normalizeMapping: status folded, empty uncovered null', () => {
    expect(normalizeMapping({ target: 'r2', status: 'Not Covered', primaryResponsibilityIds: 'c1.r1', supportingResponsibilityIds: null, uncovered: '' }, { targetKeys: ['R2'], responsibilityIds: ['C1.R1'] })).toEqual({
      target: 'R2',
      status: 'not_covered',
      primaryResponsibilityIds: ['C1.R1'],
      supportingResponsibilityIds: [],
      uncovered: null,
    });
  });
});

// ---------------------------------------------------------------------------
describe('step.ts', () => {
  it('clinic gold: patch then remap; output equals the gold, no finding', async () => {
    const { result, calls } = await run();
    expect(calls.map((c) => c.name)).toEqual(['patch', 'remap']);
    expect(result.output).toEqual(gold);
    expect(result).toMatchObject({ ok: true, changed: true, calls: 2 });
    expect(result.findings).toEqual([]);
  });

  it('remap asks the open targets and those of requirements a new responsibility rests on', async () => {
    const { calls } = await run({ patch: patch({ addResponsibilities: [addResp({ requirementIds: ['R1', 'R2'], issueIds: ISSUE_IDS })] }) });
    expect((toProviderSchema(calls[1]!.schema) as any).properties.mappings.items.properties.target.enum).toEqual(['R1', 'R1#1', 'R1#2', 'R2', 'R2#1', 'R2#2']);
  });

  it('no issue: no call, the model and revision stay', async () => {
    const quiet = { ...interactions, concerns: [], scenarios: interactions.scenarios.map((s) => ({ ...s, status: 'covered' as const, uncovered: null })) };
    const covered = { ...mapping, mappings: mapping.mappings.map((m) => (m.status === 'partial' ? { ...m, status: 'covered' as const, uncovered: null } : m)) };
    const fake = fakeLlm();
    const result = await restructure(clinic, analysis, model, covered, quiet, characteristics, { artefactDir: dir }, fake.deps);
    expect(fake.calls).toHaveLength(0);
    expect(result).toMatchObject({ ok: true, changed: false, calls: 0 });
    expect(result.output.model).toEqual(model);
    expect(result.output.openIssueIds).toEqual([]);
  });

  it('declines only: no change, revision stays, no remap', async () => {
    const { result, calls } = await run({ patch: patch({ declined: ISSUE_IDS.map(decline) }) });
    expect(calls.map((c) => c.name)).toEqual(['patch']);
    expect(result.changed).toBe(false);
    expect(result.output.model.revision).toBe(0);
    expect(result.output.changes.map((c) => [c.kind, c.subjectIds])).toEqual(ISSUE_IDS.map((id) => ['decline', [id]]));
    expect(result.output.openIssueIds).toEqual([]);
  });

  it('a split: new component by key, moves into it, rationale update; ids, revision and change log', async () => {
    const { result } = await run({
      patch: patch({
        newComponents: [{ key: 'N1', name: 'Tra cứu của nhân viên', kind: 'component', purpose: 'p', boundaryRationale: 'b', reason: 'Tách.', issueIds: ['CN1'] }],
        moves: [
          { id: 'OP4', toComponentId: 'N1', reason: 'Tách.', issueIds: ['CN1'] },
          { id: 'C3.R2', toComponentId: 'N1', reason: 'Tách.', issueIds: ['CN1'] },
        ],
        updateRationales: [{ componentId: 'C3', boundaryRationale: 'Chỉ còn bệnh nhân.', reason: 'Tách.', issueIds: ['CN1'] }],
        declined: declineAll(),
      }),
      remap: { mappings: [] },
    });
    expect(comp(result.output.model, 'C4')).toMatchObject({ name: 'Tra cứu của nhân viên', operationIds: ['OP4'], responsibilities: [{ id: 'C3.R2' }] });
    expect(comp(result.output.model, 'C3')!.boundaryRationale).toBe('Chỉ còn bệnh nhân.');
    expect(result.output.model.revision).toBe(1);
    expect(result.output.changes.map((c) => [c.id, c.kind, c.subjectIds[0]])).toEqual([
      ['CHG1', 'add_component', 'C4'],
      ['CHG2', 'move_operation', 'OP4'],
      ['CHG3', 'move_responsibility', 'C3.R2'],
      ['CHG4', 'update_rationale', 'C3'],
      ['CHG5', 'decline', 'S3'],
      ['CHG6', 'decline', 'S4'],
      ['CHG7', 'decline', 'M4'],
    ]);
    const m = result.output.mapping.mappings.find((x) => x.id === 'M10')!;
    expect(m.componentIds).toEqual(['C2', 'C3', 'C4']);
  });

  it('a merge: code removes the component the moves emptied, drops its relationships and logs each step', async () => {
    const { result } = await run({
      patch: patch({
        moves: ['OP3', 'OP4', 'C3.R1', 'C3.R2'].map((id) => ({ id, toComponentId: 'C1', reason: 'Gộp.', issueIds: ['CN1'] })),
        declined: declineAll(),
      }),
      remap: { mappings: [] },
    });
    expect(result.output.model.components.map((c) => c.id)).toEqual(['C1', 'C2']);
    const removed = result.output.changes.find((c) => c.kind === 'remove_component')!;
    expect(removed).toMatchObject({ subjectIds: ['C3'], issueIds: ['CN1'] });
    expect(result.output.changes.filter((c) => c.kind === 'drop_relationship').map((c) => c.subjectIds)).toEqual([
      ['REL1', 'C3'],
      ['REL3', 'C3'],
    ]);
    expect(result.ok).toBe(true);
  });

  it('a merge of responsibilities that empties a component removes it too (pattern of run 16-39-37-660Z)', async () => {
    const { result } = await run({
      patch: patch({
        mergeResponsibilities: ['C3.R1', 'C3.R2'].map((responsibilityId) => ({ responsibilityId, intoResponsibilityId: 'C2.R1', text: 'Chặn truy cập khác chủ sở hữu và chỉ hiển thị dữ liệu trong phạm vi quyền.', issueIds: ['CN1'] })),
        moves: ['OP3', 'OP4'].map((id) => ({ id, toComponentId: 'C2', reason: 'Theo trách nhiệm.', issueIds: ['CN1'] })),
        declined: declineAll(),
      }),
      remap: { mappings: [] },
    });
    expect(result.output.model.components.map((c) => c.id)).toEqual(['C1', 'C2']);
    expect(result.output.changes.map((c) => c.kind)).toEqual(['move_operation', 'move_operation', 'merge_responsibility', 'merge_responsibility', 'decline', 'decline', 'decline', 'remove_component', 'drop_relationship', 'drop_relationship']);
  });

  it('a component that was already empty before the pass is not removed', async () => {
    const empty = { id: 'C4', name: 'Trống', kind: 'component' as const, purpose: 'p', responsibilities: [], boundaryRationale: null, operationIds: [] };
    const withEmpty: RestructuredModel = { ...model, components: [...model.components, empty] };
    const fake = fakeLlm({ patch: patch({ addResponsibilities: [addResp()], declined: declineAll() }), remap: { mappings: [] } });
    const result = await restructure(clinic, analysis, withEmpty, mapping, interactions, characteristics, { answered, artefactDir: dir }, fake.deps);
    expect(result.output.model.components.map((c) => c.id)).toContain('C4');
    expect(result.output.changes.map((c) => c.kind)).not.toContain('remove_component');
  });

  it('merge_responsibility: the duplicate goes, mappings follow the one kept', async () => {
    // Pattern of run clinic/2026-11-18T16-39-37-660Z: an overlap that moves could not remove.
    const { result } = await run({
      patch: patch({
        mergeResponsibilities: [
          { responsibilityId: 'C2.R2', intoResponsibilityId: 'C2.R1', text: 'Cùng một nghĩa vụ.', issueIds: ['CN1'] },
          { responsibilityId: 'C3.R1', intoResponsibilityId: 'C2.R1', text: 'Cùng một nghĩa vụ.', issueIds: ['CN1'] },
        ],
        declined: declineAll(),
      }),
      remap: { mappings: [] },
    });
    expect(result.changed).toBe(true);
    expect(result.output.model.revision).toBe(1);
    expect(result.output.changes.map((c) => [c.kind, c.subjectIds])).toEqual([
      ['merge_responsibility', ['C2.R2', 'C2.R1', 'C2']],
      ['merge_responsibility', ['C3.R1', 'C2.R1', 'C3', 'C2']],
      ['decline', ['S3']],
      ['decline', ['S4']],
      ['decline', ['M4']],
    ]);
    const ids = result.output.model.components.flatMap((c) => c.responsibilities.map((r) => r.id));
    expect(ids).not.toContain('C2.R2');
    expect(ids).not.toContain('C3.R1');
    const byId = new Map(result.output.mapping.mappings.map((m) => [m.id, m]));
    // M10 cited C2.R1, C2.R2 as primary and C3.R1 as supporting: each now C2.R1, once, primary only.
    expect(byId.get('M10')).toMatchObject({ primaryResponsibilityIds: ['C2.R1'], supportingResponsibilityIds: ['C2.R3', 'C3.R2'], componentIds: ['C2', 'C3'] });
    expect(byId.get('M12')).toMatchObject({ primaryResponsibilityIds: ['C2.R1'], supportingResponsibilityIds: ['C2.R3'] });
    for (const m of result.output.mapping.mappings) for (const id of [...m.primaryResponsibilityIds, ...m.supportingResponsibilityIds]) expect(ids).toContain(id);
    expect(result.output.openIssueIds).toEqual([]);
  });

  it('merge_responsibility: unknown ids drop the change, a merge into itself is rejected', async () => {
    const { result } = await run({
      patch: patch({
        mergeResponsibilities: [
          { responsibilityId: 'C9.R1', intoResponsibilityId: 'C2.R1', text: 't', issueIds: ['CN1'] },
          { responsibilityId: 'C2.R1', intoResponsibilityId: 'C9.R1', text: 't', issueIds: ['CN1'] },
          { responsibilityId: 'C2.R1', intoResponsibilityId: 'C2.R1', text: 't', issueIds: ['CN1'] },
        ],
        declined: ISSUE_IDS.map(decline),
      }),
    });
    expect(byRule(result.findings, RULES.UNKNOWN_RESPONSIBILITY).map((f) => f.path)).toEqual(['/mergeResponsibilities/0/responsibilityId', '/mergeResponsibilities/1/intoResponsibilityId']);
    expect(byRule(result.findings, RULES.REJECTED).map((f) => f.path)).toEqual(['/mergeResponsibilities/2']);
    expect(result.changed).toBe(false);
  });

  describe('a merge never drops an obligation', () => {
    const OWN_CANCEL = 'Chỉ cho bệnh nhân hủy lịch hẹn của chính mình và từ chối yêu cầu hủy của nhân viên phòng khám.';
    const ACCESS = 'Quyết định một yêu cầu truy cập có nằm trong phạm vi sở hữu và phòng khám của người yêu cầu hay không.';
    const CANCEL_CONFIRMED = 'Cho phép hủy mọi lịch hẹn đã xác nhận mà không có thêm điều kiện.';
    const REFUSE_UNCONFIRMED = 'Từ chối yêu cầu hủy lịch hẹn không ở trạng thái đã xác nhận, không ghi lịch sử hủy và không giải phóng slot.';
    const responsibility = (id: string, text: string, basis: Basis, sourceRequirementIds: string[]) => ({ id, text, basis, sourceRequirementIds });
    /** The clinic model with these responsibilities added to C1 and C2. */
    const withResponsibilities = (c1: ReturnType<typeof responsibility>[], c2: ReturnType<typeof responsibility>[] = []): RestructuredModel => ({
      ...model, components: model.components.map((c) => (c.id === 'C1' ? { ...c, responsibilities: [...c.responsibilities, ...c1] } : c.id === 'C2' ? { ...c, responsibilities: [...c.responsibilities, ...c2] } : c)),
    });
    const merge = (responsibilityId: string, intoResponsibilityId: string, text: string) => ({ responsibilityId, intoResponsibilityId, text, issueIds: ['CN1'] });
    const pass = async (from: RestructuredModel, merges: ReturnType<typeof merge>[], earlier?: string[]) => {
      const fake = fakeLlm({ patch: patch({ mergeResponsibilities: merges, declined: declineAll() }), remap: { mappings: [] } });
      const result = await restructure(clinic, analysis, from, mapping, interactions, characteristics, { answered, artefactDir: dir, ...(earlier ? { earlier } : {}) }, fake.deps);
      const all = new Map(result.output.model.components.flatMap((c) => c.responsibilities.map((r) => [r.id, r])));
      return { result, all, calls: fake.calls };
    };

    it('the merged sentence, the requirements of both, and explicit when either was stated', async () => {
      const text = 'Quyết định yêu cầu truy cập có nằm trong phạm vi sở hữu và phòng khám của người yêu cầu hay không, và chỉ cho bệnh nhân hủy lịch hẹn của chính mình, từ chối yêu cầu hủy của nhân viên phòng khám.';
      const { result, all } = await pass(withResponsibilities([responsibility('C1.R8', OWN_CANCEL, 'explicit', ['R2'])], [responsibility('C2.R9', ACCESS, 'inferred', ['R4'])]), [merge('C1.R8', 'C2.R9', text)]);
      expect(all.has('C1.R8')).toBe(false);
      expect(all.get('C2.R9')).toEqual({ id: 'C2.R9', text, sourceRequirementIds: ['R4', 'R2'], basis: 'explicit' });
      expect(byRule(result.findings, RULES.MERGE_LEFT_OUT)).toEqual([]);
      // The log says what was merged and what is left: the LLM gives no reason for a merge.
      expect(result.output.changes.find((c) => c.kind === 'merge_responsibility')!.reason).toBe(`Merged "${OWN_CANCEL}" into "${ACCESS}". It now says: "${text}"`);
    });

    it.each([['unchanged', CANCEL_CONFIRMED], ['empty', ' ']])('run pr19-clinic-2026-12-07b, pass 1: the refusal an earlier pass added survives a merge whose sentence is %s', async (_case, text) => {
      const from = withResponsibilities([responsibility('C1.R6', CANCEL_CONFIRMED, 'unknown', ['R2']), responsibility('C1.R9', REFUSE_UNCONFIRMED, 'unknown', ['R2'])]);
      const { result, all } = await pass(from, [merge('C1.R9', 'C1.R6', text)]);
      expect(all.has('C1.R9')).toBe(false);
      expect(all.get('C1.R6')).toMatchObject({ text: `${CANCEL_CONFIRMED} ${REFUSE_UNCONFIRMED}`, basis: 'unknown' });
      expect(byRule(result.findings, RULES.MERGE_LEFT_OUT).map((f) => [f.severity, f.path])).toEqual([['info', '/mergeResponsibilities/0/text']]);
    });

    it('several merged into one with different sentences: the fullest one, and whatever it leaves out', async () => {
      const own = 'Chặn mọi yêu cầu xem hồ sơ của chủ sở hữu khác.';
      const from = withResponsibilities([responsibility('C1.R8', OWN_CANCEL, 'explicit', ['R2'])], [responsibility('C2.R8', own, 'explicit', ['R4']), responsibility('C2.R9', ACCESS, 'inferred', ['R4'])]);
      const fuller = `${ACCESS.slice(0, -1)}, và chặn mọi yêu cầu xem hồ sơ của chủ sở hữu khác.`;
      const { all } = await pass(from, [merge('C2.R8', 'C2.R9', fuller), merge('C1.R8', 'C2.R9', ACCESS)]);
      expect(all.get('C2.R9')).toMatchObject({ text: `${fuller} ${OWN_CANCEL}`, sourceRequirementIds: ['R4', 'R2'], basis: 'explicit' });
    });

    it('a stated rule and an assumption stay apart: code declines the issue and says why', async () => {
      const from = withResponsibilities([responsibility('C1.R8', 'Chỉ cho bệnh nhân đặt lịch cho chính mình.', 'unknown', ['R1'])]);
      const { result, all } = await pass(from, [merge('C1.R8', 'C2.R1', 'Chặn truy cập khác chủ sở hữu và chỉ cho bệnh nhân đặt lịch cho chính mình.')]);
      expect(all.get('C1.R8')).toEqual(from.components[0]!.responsibilities.at(-1));
      expect(all.get('C2.R1')).toEqual(model.components[1]!.responsibilities[0]);
      const declined = result.output.changes.find((c) => c.subjectIds[0] === 'CN1')!;
      expect(declined).toMatchObject({ kind: 'decline', issueIds: ['CN1'] });
      expect(declined.reason).toContain('an answer the Solution Architect has not confirmed');
      expect(byRule(result.findings, RULES.MERGE_ASSUMPTION).map((f) => [f.severity, f.path, f.recordId])).toEqual([['info', '/mergeResponsibilities/0', declined.id]]);
      expect(result).toMatchObject({ changed: false, output: { openIssueIds: [] } });
    });
  });

  it('says in plain words what it changed, for the pass after it, and shows that pass what came before', async () => {
    const { result } = await run({ patch: patch({ addResponsibilities: [addResp()], declined: declineAll() }), remap: { mappings: [] } });
    expect(result.applied).toEqual(['added to Quản lý lịch hẹn: "Chỉ bệnh nhân hủy lịch của mình." (why: Solution Architect trả lời.)']);
    const next = await run({ patch: patch({ declined: ISSUE_IDS.map(decline) }) }, { earlier: result.applied });
    expect(next.calls[0]!.messages[1]!.content).toContain(`## Changed in earlier passes\n- ${result.applied[0]}\n`);
    expect(next.result.applied).toEqual([]);
    expect(readOut('input.json').earlier).toEqual(result.applied);
  });

  it('mutates none of its arguments', async () => {
    const args = [clone(clinic), clone(analysis), clone(model), clone(mapping), clone(interactions), clone(characteristics)] as const;
    for (const a of args) deepFreeze(a);
    await expect(restructure(...args, { artefactDir: dir }, fakeLlm().deps)).resolves.toMatchObject({ ok: true });
  });
});

// ---------------------------------------------------------------------------
describe('rules.ts', () => {
  it('RULES has exactly the 25 ids, all STEP7-', () => {
    const ids = Object.values(RULES);
    expect(ids).toHaveLength(25);
    expect(new Set(ids).size).toBe(25);
    for (const id of ids) expect(id).toMatch(/^STEP7-[A-Z-]+$/);
  });

  it('SCHEMA drops a bad change; every list missing is blocking', async () => {
    const { result } = await run({ patch: patch({ addResponsibilities: [{ componentId: 'C1' }, addResp({ issueIds: ISSUE_IDS })] }) });
    expect(byRule(result.findings, RULES.SCHEMA).map((f) => [f.path, f.severity])).toEqual([['/addResponsibilities/0', 'warning']]);
    expect(result.output.changes).toHaveLength(1);
    const blocked = await run({ patch: { something: [] } });
    expect(byRule(blocked.result.findings, RULES.SCHEMA)[0]).toMatchObject({ severity: 'blocking' });
    expect(blocked.result.ok).toBe(false);
  });

  it('UNKNOWN-COMPONENT: an undeclared key or unknown id drops the change', async () => {
    const { result } = await run({ patch: patch({ moves: [{ id: 'OP4', toComponentId: 'N2', reason: 'r', issueIds: ['CN1'] }], addResponsibilities: [addResp({ componentId: 'C9' })], declined: ISSUE_IDS.map(decline) }) });
    expect(byRule(result.findings, RULES.UNKNOWN_COMPONENT).map((f) => f.path)).toEqual(['/moves/0/toComponentId', '/addResponsibilities/0/componentId']);
    expect(result.changed).toBe(false);
  });

  it('UNKNOWN-MOVED drops a move of an id that is neither an operation nor a responsibility', async () => {
    const { result } = await run({
      patch: patch({
        moves: [
          { id: 'OP9', toComponentId: 'C1', reason: 'r', issueIds: ['CN1'] },
          { id: 'C9.R1', toComponentId: 'C1', reason: 'r', issueIds: ['CN1'] },
        ],
        declined: ISSUE_IDS.map(decline),
      }),
    });
    expect(byRule(result.findings, RULES.UNKNOWN_MOVED).map((f) => f.path)).toEqual(['/moves/0/id', '/moves/1/id']);
    expect(result.changed).toBe(false);
  });

  it('dropRelationships removes a dependency the model does not need; an unknown one is UNKNOWN-RELATIONSHIP', async () => {
    const { result } = await run({
      patch: patch({
        dropRelationships: [
          { relationshipId: 'REL3', reason: 'Không responsibility nào cần.', issueIds: ['CN1'] },
          { relationshipId: 'REL9', reason: 'r', issueIds: ['CN1'] },
        ],
        declined: declineAll(),
      }),
      remap: { mappings: [] },
    });
    expect(result.output.model.relationships.map((r) => r.id)).toEqual(['REL1', 'REL2']);
    expect(result.output.changes[0]).toMatchObject({ kind: 'drop_relationship', subjectIds: ['REL3', 'C3', 'C1'], issueIds: ['CN1'] });
    expect(byRule(result.findings, RULES.UNKNOWN_RELATIONSHIP).map((f) => f.path)).toEqual(['/dropRelationships/1/relationshipId']);
    expect(result.changed).toBe(true);
  });

  it('a decline with a question is ask_ba: no change, a question for the Solution Architect, the issue is not open', async () => {
    const { result } = await run({
      patch: patch({
        declined: [{ issueId: 'CN1', reason: 'Input không nói.', question: 'Nhân viên có được hủy lịch thay bệnh nhân không?' }, ...declineAll()],
      }),
    });
    expect(result.changed).toBe(false);
    expect(result.output.model.revision).toBe(0);
    expect(result.output.changes.map((c) => c.kind)).toEqual(['ask_ba', 'decline', 'decline', 'decline']);
    expect(result.output.questions).toEqual([{ issueId: 'CN1', issueText: expect.any(String), question: 'Nhân viên có được hủy lịch thay bệnh nhân không?' }]);
    expect(result.output.openIssueIds).toEqual([]);
  });

  it('settled issues of earlier passes reach the patch prompt', async () => {
    const settled = [{ issueId: 'CN7', source: 'concern' as const, issueText: 'Kết quả không đạt thì xử lý ra sao.', decision: 'ask_ba' as const, reason: 'Input không nói.', question: 'Kết quả không đạt thì làm gì?' }];
    const fake = fakeLlm();
    await restructure(clinic, analysis, model, mapping, interactions, characteristics, { answered, settled, artefactDir: dir }, fake.deps);
    const user = fake.calls[0]!.messages[1]!.content;
    expect(user).toContain('## Settled in earlier passes\n- (asked the Solution Architect) Kết quả không đạt thì xử lý ra sao.\n  question: Kết quả không đạt thì làm gì?');
  });

  it('UNKNOWN-REQUIREMENT, UNKNOWN-ISSUE, NO-ISSUE and NO-SOURCE keep the change', async () => {
    const { result } = await run({ patch: patch({ addResponsibilities: [addResp({ requirementIds: ['R9'], issueIds: ['X1'] })], declined: [...ISSUE_IDS.map(decline), decline('X2')] }) });
    expect(byRule(result.findings, RULES.UNKNOWN_REQUIREMENT).map((f) => f.recordId)).toEqual(['CHG1']);
    expect(byRule(result.findings, RULES.UNKNOWN_ISSUE).map((f) => f.path)).toEqual(['/addResponsibilities/0/issueIds/0', '/declined/4/issueId']);
    expect(byRule(result.findings, RULES.NO_ISSUE).map((f) => f.recordId)).toEqual(['CHG1']);
    expect(byRule(result.findings, RULES.NO_SOURCE).map((f) => f.recordId)).toEqual(['CHG1']);
    expect(result.changed).toBe(true);
  });

  it('DUPLICATE-KEY drops the second new component with the same key', async () => {
    const nc = (name: string) => ({ key: 'N1', name, kind: 'external_system', purpose: 'p', boundaryRationale: 'b', reason: 'r', issueIds: ['CN1'] });
    const { result } = await run({ patch: patch({ newComponents: [nc('A'), nc('B')], declined: declineAll() }), remap: { mappings: [] } });
    expect(byRule(result.findings, RULES.DUPLICATE_KEY).map((f) => f.path)).toEqual(['/newComponents/1/key']);
    expect(result.output.model.components.map((c) => c.name)).toContain('A');
  });

  it('REJECTED: a change the model cannot take is not applied and carries no record id', async () => {
    const { result } = await run({
      patch: patch({
        moves: [{ id: 'C3.R1', toComponentId: 'C3', reason: 'r', issueIds: ['CN1'] }],
        addRelationships: [{ from: 'C3', to: 'C2', capability: 'c', requirementIds: [], basis: 'inferred', rationale: 'r', issueIds: ['CN1'] }],
        declined: ISSUE_IDS.map(decline),
      }),
    });
    expect(byRule(result.findings, RULES.REJECTED).map((f) => [f.path, f.recordId])).toEqual([
      ['/moves/0', undefined],
      ['/addRelationships/0', undefined],
    ]);
    expect(result.changed).toBe(false);
  });

  it('addRelationships: the new dependency carries its mode; an odd mode is UNKNOWN-VALUE and becomes unknown', async () => {
    const { result } = await run({
      patch: patch({
        addRelationships: [
          { from: 'C1', to: 'C3', capability: 'báo lịch đã hủy', requirementIds: ['R2'], basis: 'inferred', mode: 'async', rationale: 'r', issueIds: ['CN1'] },
          { from: 'C2', to: 'C1', capability: 'c', requirementIds: [], basis: 'unknown', mode: 'queued', rationale: 'r', issueIds: ['CN1'] },
        ],
        declined: ['S3', 'S4', 'M4'].map(decline),
      }),
      remap: { mappings: [] },
    });
    expect(result.output.model.relationships.slice(-2).map((r) => [r.id, r.from, r.to, r.mode])).toEqual([
      ['REL4', 'C1', 'C3', 'async'],
      ['REL5', 'C2', 'C1', 'unknown'],
    ]);
    expect(byRule(result.findings, RULES.UNKNOWN_VALUE).map((f) => f.path)).toEqual(['/addRelationships/1/mode']);
  });

  it('EMPTY-COMPONENT: a new component left empty; an external system is not reported', async () => {
    const nc = (key: string, kind: string) => ({ key, name: key, kind, purpose: 'p', boundaryRationale: 'b', reason: 'r', issueIds: ['CN1'] });
    const { result } = await run({ patch: patch({ newComponents: [nc('N1', 'component'), nc('N2', 'external_system')], declined: declineAll() }), remap: { mappings: [] } });
    expect(byRule(result.findings, RULES.EMPTY_COMPONENT).map((f) => f.recordId)).toEqual(['CHG1']);
  });

  it('OPEN-ISSUE: one warning per issue nothing answers', async () => {
    const { result } = await run({ patch: patch({ addResponsibilities: [addResp()] }) });
    expect(byRule(result.findings, RULES.OPEN_ISSUE).map((f) => f.message)).toEqual([expect.stringContaining('S3'), expect.stringContaining('S4'), expect.stringContaining('M4')]);
    expect(result.output.openIssueIds).toEqual(['S3', 'S4', 'M4']);
  });

  it('remap rules: unknown target, duplicate, unknown id, role conflict, gap texts, not remapped', async () => {
    const m = (o: Record<string, unknown>) => ({ target: 'R2', status: 'covered', primaryResponsibilityIds: ['C1.R5'], supportingResponsibilityIds: [], uncovered: null, ...o });
    const { result } = await run({
      remap: {
        mappings: [
          m({ target: 'R1' }),
          m({ primaryResponsibilityIds: ['C9.R1', 'C1.R5'], supportingResponsibilityIds: ['C1.R5'], uncovered: 'thừa' }),
          m({}),
          m({ target: 'R2#1', status: 'partial', uncovered: null }),
        ],
      },
    });
    expect(byRule(result.findings, RULES.UNKNOWN_TARGET).map((f) => f.path)).toEqual(['/mappings/0/target']);
    expect(byRule(result.findings, RULES.DUPLICATE_TARGET).map((f) => f.path)).toEqual(['/mappings/2/target']);
    expect(byRule(result.findings, RULES.UNKNOWN_RESPONSIBILITY).map((f) => f.recordId)).toEqual(['M4']);
    expect(byRule(result.findings, RULES.ROLE_CONFLICT).map((f) => f.recordId)).toEqual(['M4']);
    expect(byRule(result.findings, RULES.GAP_ON_COVERED).map((f) => f.recordId)).toEqual(['M4']);
    expect(byRule(result.findings, RULES.NO_GAP_TEXT).map((f) => f.recordId)).toEqual(['M5']);
    expect(byRule(result.findings, RULES.NOT_REMAPPED).map((f) => f.message)).toEqual([expect.stringContaining('R2#2')]);
    expect(result.output.mapping.mappings.find((x) => x.id === 'M6')).toEqual(mapping.mappings.find((x) => x.id === 'M6'));
  });

  it('remap: a target called covered that names no responsibility is unknown, as in step 4', async () => {
    const m = (target: string, status: string, primaryResponsibilityIds: string[], uncovered: string | null = null) => ({ target, status, primaryResponsibilityIds, supportingResponsibilityIds: [], uncovered });
    const { result } = await run({ remap: { mappings: [m('R2', 'covered', []), m('R2#1', 'covered', ['C1.R5']), m('R2#2', 'partial', [], 'Thiếu.')] } });
    expect(result.output.mapping.mappings.filter((x) => x.target.requirementId === 'R2').map((x) => x.status)).toEqual(['unknown', 'covered', 'partial']);
    expect(byRule(result.findings, RULES.NO_RESPONSIBILITY).map((f) => [f.severity, f.path])).toEqual([['warning', '/mappings/0/primaryResponsibilityIds'], ['warning', '/mappings/2/primaryResponsibilityIds']]);
  });

  it('EMPTY-INPUT: no component, no call', async () => {
    const fake = fakeLlm();
    const result = await restructure(clinic, analysis, { revision: 0, components: [], relationships: [] }, mapping, interactions, characteristics, { artefactDir: dir }, fake.deps);
    expect(fake.calls).toHaveLength(0);
    expect(result.findings.map((f) => [f.ruleId, f.severity])).toEqual([[RULES.EMPTY_INPUT, 'blocking']]);
  });

  it('every finding parses and names a field', async () => {
    const { result } = await run({ patch: patch({ addResponsibilities: [addResp({ requirementIds: ['R9'], issueIds: [] })], updateRationales: [{ componentId: 'C3', boundaryRationale: 'b', reason: 'r', issueIds: [] }] }) });
    for (const f of result.findings) {
      expect(Finding.safeParse(f).success).toBe(true);
      expect(f.message).toMatch(/Field|Fields|change|record/);
    }
  });
});

// ---------------------------------------------------------------------------
describe('failure paths and artefacts', () => {
  it('patch call fails: model unchanged, every issue open, not ok', async () => {
    const { result, calls } = await run({ patch: 'fail' });
    expect(calls).toHaveLength(1);
    expect(result.ok).toBe(false);
    expect(result.output.model).toEqual(model);
    expect(result.output.openIssueIds).toEqual(ISSUE_IDS);
  });

  it('remap fails: the change stays, the mapping is the earlier one re-derived', async () => {
    const { result } = await run({ remap: 'fail' });
    expect(result.changed).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.output.mapping.mappings.find((m) => m.id === 'M4')!.status).toBe('partial');
  });

  it('writes the four files and a sub-directory per call', async () => {
    const { result, calls } = await run();
    expect(calls.map((c) => c.artefactDir)).toEqual([join(dir, 'patch'), join(dir, 'remap')]);
    expect(readOut('output.json')).toEqual({ ...result.output, calls: 2 });
    expect(readOut('findings.json')).toEqual(result.findings);
    expect(Object.keys(readOut('normalized.json'))).toEqual(['patch', 'mappings']);
    expect(existsSync(join(dir, 'input.json'))).toBe(true);
  });

  it('expectation file and gold note', () => {
    const e = readJson('clinic/gold/7-restructure.expect.json');
    expect(Object.keys(e).sort()).toEqual(['maxOpenIssues', 'mustCover', 'note', 'samples']);
    expect(gold.openIssueIds.length).toBeLessThanOrEqual(e.maxOpenIssues);
    for (const id of e.mustCover) expect(gold.mapping.mappings.find((m) => m.target.requirementId === id && m.target.criterionIndex === null)!.status).toBe('covered');
    expect(readJson('clinic/gold/7-restructure.json').note).toContain('chủ đồ án review');
    expect(mamaCrm.functional_requirements.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
describe('directory structure', () => {
  const stepDir = new URL('./', import.meta.url);
  const files = readdirSync(stepDir);
  const ALLOWED = ['contract.ts', 'prompt.ts', 'normalize.ts', 'rules.ts', 'step.ts', 'step.test.ts', 'step.live.test.ts'];
  const specifiers = (text: string) => [...text.matchAll(/^\s*(?:import|export)\s[^;]*?from\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]!);

  it('holds exactly the step files', () => {
    expect([...files].sort()).toEqual([...ALLOWED].sort());
  });

  it('imports only what the directory rule allows', () => {
    for (const f of files.filter((n) => n.endsWith('.ts'))) {
      for (const s of specifiers(readFileSync(new URL(f, stepDir), 'utf8'))) {
        const ok = s === 'zod' || s.startsWith('node:') || (s === 'vitest' && f.endsWith('.test.ts')) || /^\.\.\/\.\.\/(contracts|core|llm)\//.test(s) || /^\.\/(contract|prompt|normalize|rules|step)\.js$/.test(s);
        expect(ok, `${f} imports ${s}`).toBe(true);
      }
    }
  });

  it('nothing outside the directory but pipeline/ imports it', () => {
    const walk = (url: URL): URL[] =>
      readdirSync(url, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(new URL(`${e.name}/`, url)) : e.name.endsWith('.ts') ? [new URL(e.name, url)] : []));
    for (const file of [new URL('../../', import.meta.url), new URL('../../../eval/', import.meta.url)].flatMap(walk)) {
      if (file.pathname.includes('/steps/7-restructure/') || file.pathname.includes('/src/pipeline/')) continue;
      for (const s of specifiers(readFileSync(file, 'utf8'))) expect(s, file.pathname).not.toContain('7-restructure');
    }
  });
});
