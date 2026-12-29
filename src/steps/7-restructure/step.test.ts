import { createHash } from 'node:crypto';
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
import { ChangeRecord, IssueRecord, RestructuredModel, RestructureOutput, type SettledIssue } from '../../contracts/restructure.js';
import { WorkflowAnalysis } from '../../contracts/workflows.js';
import { toProviderSchema } from '../../llm/schema.js';
import type { StructuredCall, StructuredResult } from '../../llm/structured.js';
import { buildPatchSchema, buildRemapSchema, NEW_KEYS, PATCH_LISTS } from './contract.js';
import { normalizeChange, normalizeMapping, normalizePatch } from './normalize.js';
import { buildPatchMessages, buildRemapMessages, changeLines } from './prompt.js';
import { RULES } from './rules.js';
import { collectIssues, cycleIssues, restructure } from './step.js';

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

/** A model of these components with these dependencies, `REL1` first; the capability says what `to` gives. */
function sketch(names: readonly string[], edges: readonly (readonly [from: string, to: string])[], external: readonly string[] = []): RestructuredModel {
  const id = (name: string) => `C${names.indexOf(name) + 1}`;
  return {
    revision: 0,
    components: names.map((name) => ({ id: id(name), name, kind: external.includes(name) ? 'external_system' : 'component', purpose: 'p', responsibilities: [], boundaryRationale: null, operationIds: [] })),
    relationships: edges.map(([from, to], i) => ({ ...interactions.relationships[0]!, id: `REL${i + 1}`, from: id(from), to: id(to), capability: `what ${to} holds` })),
  };
}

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
    const issues = collectIssues(analysis, model, mapping, interactions, characteristics);
    expect(issues.map((i) => [i.id, i.source])).toEqual([
      ['CN1', 'concern'],
      ['S3', 'scenario'],
      ['S4', 'scenario'],
      ['M4', 'mapping'],
    ]);
    expect(issues[3]!.text).toContain('R2 is partial');
  });

  it('a mapping issue settled earlier with the same id and text is left out; a changed one is not', () => {
    const m4 = collectIssues(analysis, model, mapping, interactions, characteristics).find((i) => i.id === 'M4')!;
    const settled = (o: Partial<{ issueText: string }>) => [{ issueId: 'M4', source: 'mapping' as const, issueText: m4.text, decision: 'decline' as const, reason: 'r', question: null, ...o }];
    expect(collectIssues(analysis, model, mapping, interactions, characteristics, settled({})).map((i) => i.id)).toEqual(['CN1', 'S3', 'S4']);
    // Run mama-crm 04-59-49: the remap reworded the uncovered sentence of a declined mapping; it is still the same issue.
    expect(collectIssues(analysis, model, mapping, interactions, characteristics, settled({ issueText: 'R2 is partial: câu khác.' })).map((i) => i.id)).not.toContain('M4');
    expect(collectIssues(analysis, model, mapping, interactions, characteristics, settled({ issueText: 'R2 is not_covered: khác.' })).map((i) => i.id)).toContain('M4');
  });

  describe('a decision of an earlier pass on a concern, a scenario or a proposal', () => {
    const settle = (issueId: string, source: SettledIssue['source'], o: Partial<SettledIssue> = {}): SettledIssue => ({ issueId, source, issueText: 'câu cũ', decision: 'decline', reason: 'r', question: null, ...o });
    const left = (settled: SettledIssue[], ch = characteristics) => collectIssues(analysis, model, mapping, interactions, ch, settled).map((i) => i.id);

    it('leaves the concern or scenario out by its id, whatever the decision and the text', () => {
      expect(left([settle('CN1', 'concern'), settle('S3', 'scenario', { decision: 'ask_ba', question: 'Ai quyết?' })])).toEqual(['S4', 'M4']);
      expect(left([settle('CN1', 'scenario')])).toContain('CN1');
    });

    it('ends when step 5 judged the record again, until a later pass settles it once more', () => {
      expect(left([settle('CN1', 'concern', { judgedAgain: true }), settle('S3', 'scenario', { judgedAgain: true })])).toEqual(ISSUE_IDS);
      expect(left([settle('S3', 'scenario', { judgedAgain: true }), settle('S3', 'scenario')])).toEqual(['CN1', 'S4', 'M4']);
    });

    it('says nothing about a proposal with that id: step 6 numbers them anew when an operation moved (ADR 0012)', () => {
      const proposal = { id: 'P1', componentId: 'C3', operationIds: ['OP4'], targetComponentId: null, characteristicIds: ['CH3'], reason: 'r', benefit: 'b', tradeoffs: [], assumptions: [] };
      expect(left([settle('P1', 'proposal')], { ...characteristics, proposals: [proposal] })).toContain('P1');
    });
  });

  it('a target covered by nobody says so, whatever step called it', () => {
    const none = { ...mapping, mappings: mapping.mappings.map((m) => (m.id === 'M4' ? { ...m, status: 'unknown' as const, primaryResponsibilityIds: [], supportingResponsibilityIds: [], uncovered: null } : m)) };
    expect(collectIssues(analysis, model, none, interactions, characteristics).find((i) => i.id === 'M4')!.text).toBe('R2 is unknown: no responsibility is named for it, so it is not known whether the model states it');
  });

  describe('a proposal of step 6', () => {
    it('says which operations would move and where, why, what that gives and what it costs', () => {
      // Run mama-crm/cmp-opus56-mama-crm-r3, revision 0. The passes were not told the costs, and declined all 13 proposals of the stored runs.
      const proposal = {
        id: 'P1', componentId: 'C4', operationIds: ['OP2'], targetComponentId: null, characteristicIds: ['CH9'],
        reason: "Processing billing information handles clients' financial data and must comply with PCI DSS, whereas no such obligation is stated for collecting meter readings, handling identity images or processing contract or tariff changes. Keeping them together places content processing without financial data inside the same compliance boundary.",
        benefit: 'A separate component for billing information could confine access to processed financial data and its compliance rules to a smaller boundary, so that changes to the other campaign kinds need not touch it. It does not by itself establish PCI DSS compliance.',
        tradeoffs: [
          'The new component needs its own dependencies on Campaign Administration, Client Data Management, Data Format Conversion and Mandator Data Isolation.',
          'Campaign Data Deletion Control must coordinate the deletion of processed campaign content with one more data owner.',
          'The generic, configuration-driven handling of campaign kinds must stay consistent across two components so that new campaigns still need no source code changes.',
          'Data exchange, format conversion, archiving, client data management, partner supply and result management may still handle financial data, so the split reduces the compliance scope only within content processing.',
        ],
        assumptions: ["Contract or tariff changes, identity images and meter readings do not regularly contain clients' financial data."],
      };
      const stored: RestructuredModel = { revision: 0, components: [{ ...components[0]!, id: 'C4', name: 'Campaign Content Processing', operationIds: ['OP1', 'OP2'] }], relationships: [] };
      const operations = [{ ...analysis.operations[0]!, id: 'OP2', name: 'Process billing information' }];
      const issues = collectIssues({ ...analysis, operations }, stored, { ...mapping, mappings: [] }, { relationships: [], scenarios: [], concerns: [] }, { characteristics: [], proposals: [proposal] });
      expect(issues).toEqual([{
        id: 'P1',
        source: 'proposal',
        text: "Move OP2 Process billing information out of Campaign Content Processing to a new component: Processing billing information handles clients' financial data and must comply with PCI DSS, whereas no such obligation is stated for collecting meter readings, handling identity images or processing contract or tariff changes. Keeping them together places content processing without financial data inside the same compliance boundary."
          + ' Benefit: A separate component for billing information could confine access to processed financial data and its compliance rules to a smaller boundary, so that changes to the other campaign kinds need not touch it. It does not by itself establish PCI DSS compliance.'
          + ' Trade-offs: The new component needs its own dependencies on Campaign Administration, Client Data Management, Data Format Conversion and Mandator Data Isolation. Campaign Data Deletion Control must coordinate the deletion of processed campaign content with one more data owner. The generic, configuration-driven handling of campaign kinds must stay consistent across two components so that new campaigns still need no source code changes. Data exchange, format conversion, archiving, client data management, partner supply and result management may still handle financial data, so the split reduces the compliance scope only within content processing.',
      }]);
    });

    it('names several operations and the component they would go to, and no costs when it states none', () => {
      const proposal = { id: 'P1', componentId: 'C3', operationIds: ['OP3', 'OP4'], targetComponentId: 'C1', characteristicIds: ['CH3'], reason: 'Khác nhu cầu.', benefit: 'Tách tải.', tradeoffs: [], assumptions: [] };
      const [op3, op4] = ['OP3', 'OP4'].map((id) => analysis.operations.find((o) => o.id === id)!.name);
      const issue = collectIssues(analysis, model, mapping, interactions, { ...characteristics, proposals: [proposal] }).find((i) => i.id === 'P1')!;
      expect(issue.text).toBe(`Move OP3 ${op3}; OP4 ${op4} out of Tra cứu dữ liệu to Quản lý lịch hẹn: Khác nhu cầu. Benefit: Tách tải.`);
    });
  });

  describe('dependency cycles', () => {
    const quiet = { relationships: [], scenarios: [], concerns: [] };
    const covered = { ...mapping, mappings: [] };
    const issuesOf = (m: RestructuredModel, settled?: SettledIssue[]) => collectIssues(analysis, m, covered, quiet, characteristics, settled);
    const PAIR = [['Booking', 'Access'], ['Access', 'Booking']] as const;

    it('two components that need each other: who they are, then each dependency between them', () => {
      const issues = issuesOf(sketch(['Booking', 'Access', 'Reports'], [...PAIR, ['Reports', 'Booking']]));
      expect(issues).toEqual([{
        id: 'CY1',
        source: 'cycle',
        text: 'Booking and Access depend on each other in a cycle: REL1 Booking → Access (what Access holds); REL2 Access → Booking (what Booking holds).',
      }]);
      expect(IssueRecord.safeParse(issues[0]).success).toBe(true);
    });

    it('a larger cycle is one issue however many ways round it has; a separate cycle is another, in model order', () => {
      const m = sketch(['Campaigns', 'Clients', 'Transport', 'Archive', 'Reports', 'Results'], [
        ['Clients', 'Transport'], ['Transport', 'Campaigns'], ['Campaigns', 'Clients'], ['Clients', 'Campaigns'],
        ['Transport', 'Archive'], ['Results', 'Reports'], ['Reports', 'Results'],
      ]);
      const issues = issuesOf(m);
      expect(issues.map((i) => i.id)).toEqual(['CY1', 'CY2']);
      expect(issues[0]!.text).toBe(
        'Campaigns, Clients and Transport depend on each other in a cycle: REL1 Clients → Transport (what Transport holds); REL2 Transport → Campaigns (what Campaigns holds); '
        + 'REL3 Campaigns → Clients (what Clients holds); REL4 Clients → Campaigns (what Campaigns holds).',
      );
      expect(issues[1]!.text).toMatch(/^Reports and Results depend on each other in a cycle: REL6 /);
      expect(cycleIssues(m).map((c) => c.componentIds)).toEqual([['C1', 'C2', 'C3'], ['C5', 'C6']]);
    });

    it('an external system closes no cycle, and is not named in one', () => {
      expect(issuesOf(sketch(['Booking', 'Payment provider'], [['Booking', 'Payment provider'], ['Payment provider', 'Booking']], ['Payment provider']))).toEqual([]);
      const [issue] = issuesOf(sketch(['Booking', 'Access', 'Payment provider'], [...PAIR, ['Access', 'Payment provider'], ['Payment provider', 'Booking']], ['Payment provider']));
      expect(issue!.text).not.toContain('Payment provider');
    });

    it.each(['decline', 'ask_ba'] as const)('one an earlier pass settled (%s) is not raised again while its members are the same', (decision) => {
      const settle = (m: RestructuredModel): SettledIssue[] => issuesOf(m).map((i) => ({ issueId: i.id, source: i.source, issueText: i.text, decision, reason: 'Each needs the other.', question: decision === 'ask_ba' ? 'Who decides?' : null }));
      const names = ['Booking', 'Access', 'Notices', 'Reports'];
      const settled = settle(sketch(names, PAIR));
      expect(issuesOf(sketch(names, PAIR), settled)).toEqual([]);
      // The same members on a later revision: another dependency between them, other ids, and a cycle in front that takes the id CY1.
      const later = sketch(['Notices', 'Reports', 'Booking', 'Access'], [['Notices', 'Reports'], ['Reports', 'Notices'], ...PAIR]);
      expect(issuesOf(later, settled).map((i) => [i.id, i.text.split(' depend')[0]])).toEqual([['CY1', 'Notices and Reports']]);
      // The cycle that is left keeps its own number, so the stored model leads back to it.
      expect(issuesOf(later, settle(sketch(names, [['Notices', 'Reports'], ['Reports', 'Notices']]))).map((i) => i.id)).toEqual(['CY2']);
      // A member more, or one fewer, is another cycle.
      const wider = sketch(names, [...PAIR, ['Access', 'Notices'], ['Notices', 'Booking']]);
      expect(issuesOf(wider, settled).map((i) => i.text.split(' depend')[0])).toEqual(['Booking, Access and Notices']);
      expect(issuesOf(sketch(names, PAIR), settle(wider)).map((i) => i.id)).toEqual(['CY1']);
    });

    it('members are compared whole, also when a name holds a colon', () => {
      const names = ['Desk: booking', 'Access', 'Notices'];
      const settled = issuesOf(sketch(names, [['Desk: booking', 'Access'], ['Access', 'Desk: booking']])).map((i): SettledIssue => ({ issueId: i.id, source: i.source, issueText: i.text, decision: 'decline', reason: 'r', question: null }));
      expect(issuesOf(sketch(names, [['Desk: booking', 'Notices'], ['Notices', 'Desk: booking']]), settled)).toHaveLength(1);
    });
  });

  it('mama-crm recorded fixtures leave no issue', () => {
    const mamaModel = { revision: 0, components: ComponentsOutput.parse(readJson('mama-crm/gold/3-components.json').output).components, relationships: [] };
    const issues = collectIssues(
      WorkflowAnalysis.parse(readJson('mama-crm/gold/2-workflows.json').analysis),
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
  const issues = collectIssues(analysis, model, mapping, interactions, characteristics);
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

  it('a dependency cycle is listed like any other issue, and the rules say how to answer it', () => {
    const cyclic = sketch(['Booking', 'Access'], [['Booking', 'Access'], ['Access', 'Booking']]);
    const [cycle] = cycleIssues(cyclic);
    expect(buildPatchMessages(clinic, { answered }, analysis, cyclic, [cycle!.issue])[1]!.content).toContain(`## Open issues\n- [CY1] (cycle) ${cycle!.issue.text}\n`);
    // Runs of 2026-12-27: 5 of 9 mama-crm models ended with a cycle no pass had been told about.
    const rule = p[0]!.content.split('\n').find((l) => l.startsWith('- An issue marked `cycle`'))!;
    for (const phrase of ['each listed dependency', 'no responsibility of `from` needs', 'to the component on the other side', 'which need runs in each direction', 'Never drop a needed dependency only to break the cycle']) {
      expect(rule).toContain(phrase);
    }
    // In 4 stored mama-crm runs the cycle of the second pass held dependencies the first had added; "do not undo it" must not protect those.
    const undo = p[0]!.content.split('\n').find((l) => l.startsWith('- `Changed in earlier passes`'))!;
    expect(undo).toContain('when an issue marked `cycle` lists it and no responsibility needs it, drop it like any other');
    // Code moves a responsibility without its dependencies (core/patch.ts), so the one the move made needless has to be dropped too.
    expect(rule).toContain('drop the dependency this leaves without a need');
  });

  it('recognising who is acting is taken as given: such an issue is declined, not answered by a component', () => {
    // biking2 runs of 2026-12-27: 4 of 9 got a component such as "Write Access" or "User Identification", which no requirement asks for.
    const rule = p[0]!.content.split('\n').find((l) => l.startsWith('- An issue that only asks who recognises or identifies the person acting is declined'))!;
    for (const phrase of ['describes sign-in, accounts or identities', 'give that as the reason', 'leave `question` empty', 'do not answer it with a new component or responsibility']) expect(rule).toContain(phrase);
  });

  it('every kind of change is said in plain words; declined and asked issues are said elsewhere', () => {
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
      'gave Quản lý lịch hẹn a new boundary rationale (why: vì thế)',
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

  describe('a pass on a model with a dependency cycle', () => {
    const cap = (id: string, from: string, to: string) => ({ ...model.relationships[0]!, id, from, to, capability: 'đọc chủ lịch hẹn' });
    /** The gold model, whose C1 depends on C2, with C2 depending on C1 as well. */
    const cyclic: RestructuredModel = { ...model, relationships: [...model.relationships, cap('REL4', 'C2', 'C1')] };
    const pass = async (lists: Parameters<typeof patch>[0], settled: SettledIssue[] = []) => {
      const fake = fakeLlm({ patch: patch(lists), remap: { mappings: [] } });
      const result = await restructure(clinic, analysis, cyclic, mapping, interactions, characteristics, { answered, settled, artefactDir: dir }, fake.deps);
      return { result, calls: fake.calls };
    };
    const others = ISSUE_IDS.map(decline);

    it('offers the cycle as an issue; dropping one of its dependencies answers it', async () => {
      const { result, calls } = await pass({ dropRelationships: [{ relationshipId: 'REL4', reason: 'Không responsibility nào của Kiểm soát truy cập cần.', issueIds: ['CY1'] }], declined: others });
      expect((toProviderSchema(calls[0]!.schema) as any).properties.declined.items.properties.issueId.enum).toEqual([...ISSUE_IDS, 'CY1']);
      expect(result.output.issues.at(-1)).toMatchObject({ id: 'CY1', source: 'cycle' });
      expect(result.output.openIssueIds).toEqual([]);
      expect(cycleIssues(result.output.model)).toEqual([]);
      expect(result.findings.filter((f) => f.severity !== 'info')).toEqual([]);
    });

    it('a cycle every dependency of which is needed is declined with the reason, and nothing changes', async () => {
      const { result } = await pass({ declined: [...others, { issueId: 'CY1', reason: 'Hai chiều đều có responsibility cần.', question: '' }] });
      expect(result).toMatchObject({ changed: false, output: { openIssueIds: [], questions: [] } });
      expect(result.output.changes.at(-1)).toMatchObject({ kind: 'decline', subjectIds: ['CY1'], reason: 'Hai chiều đều có responsibility cần.' });
    });

    it('a question about a cycle carries the cycle in words', async () => {
      const { result } = await pass({ declined: [...others, { issueId: 'CY1', reason: 'Input không nói.', question: 'Ai giữ chủ của lịch hẹn?' }] });
      expect(result.output.questions).toEqual([{ issueId: 'CY1', issueText: cycleIssues(cyclic)[0]!.issue.text, question: 'Ai giữ chủ của lịch hẹn?', componentIds: ['C1', 'C2'], requirementIds: [] }]);
    });

    it('a cycle nothing answers stays open', async () => {
      const { result } = await pass({ declined: others });
      expect(result.output.openIssueIds).toEqual(['CY1']);
      expect(byRule(result.findings, RULES.OPEN_ISSUE).map((f) => f.message)).toEqual([expect.stringContaining('CY1')]);
    });

    it('a merge that is refused does not settle the cycle: nobody looked at its dependencies', async () => {
      const assumed = { id: 'C1.R8', text: 'Chỉ cho bệnh nhân đặt lịch cho chính mình.', sourceRequirementIds: ['R1'], basis: 'unknown' as const };
      const from: RestructuredModel = { ...cyclic, components: cyclic.components.map((c) => (c.id === 'C1' ? { ...c, responsibilities: [...c.responsibilities, assumed] } : c)) };
      const merge = { responsibilityId: 'C1.R8', intoResponsibilityId: 'C2.R1', text: 'Cả hai.', issueIds: ['CN1', 'CY1'] };
      const fake = fakeLlm({ patch: patch({ mergeResponsibilities: [merge], declined: declineAll() }) });
      const result = await restructure(clinic, analysis, from, mapping, interactions, characteristics, { answered, artefactDir: dir }, fake.deps);
      expect(result.output.changes.map((c) => [c.kind, c.subjectIds[0]])).toEqual([['decline', 'CN1'], ['decline', 'S3'], ['decline', 'S4'], ['decline', 'M4']]);
      expect(result.output.openIssueIds).toEqual(['CY1']);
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

  describe('a comment of the reviewer (ADR 0023)', () => {
    const SA1: IssueRecord = { id: 'SA1', source: 'reviewer', text: 'Nhân viên không được hủy lịch thay bệnh nhân: ghi rõ điều đó.' };
    const onComment = (lists: Parameters<typeof patch>[0]) => run({ patch: patch(lists), remap: { mappings: [] } }, { issues: [SA1] });

    it('is the only issue of the pass: what earlier steps left open is not offered, and the answer has the same lists', async () => {
      const { result, calls } = await onComment({ addResponsibilities: [addResp({ issueIds: ['SA1'] })] });
      const properties = (toProviderSchema(calls[0]!.schema) as any).properties;
      expect(properties.declined.items.properties.issueId.enum).toEqual(['SA1']);
      expect(PATCH_LISTS.reduce((n, list) => n + properties[list].items.required.length, 0)).toBe(38);
      expect(calls[0]!.messages[1]!.content).toContain(`## Open issues\n- [SA1] (reviewer) ${SA1.text}\n`);
      expect(result.output).toMatchObject({ issues: [SA1], openIssueIds: [], model: { revision: 1 }, changes: [{ kind: 'add_responsibility', issueIds: ['SA1'] }] });
      expect(readOut('input.json').issues).toEqual([SA1]);
    });

    it('declined, or asked about: nothing changes; the question is about no record of an earlier step', async () => {
      const declined = await onComment({ declined: [{ issueId: 'SA1', reason: 'R2 cho phép nhân viên hủy.', question: '' }] });
      expect(declined.result).toMatchObject({ ok: true, changed: false, output: { changes: [{ kind: 'decline', subjectIds: ['SA1'], reason: 'R2 cho phép nhân viên hủy.' }], questions: [] } });
      const asked = await onComment({ declined: [{ issueId: 'SA1', reason: 'Input không nói.', question: 'Giới hạn là bao nhiêu?' }] });
      expect(asked.result.output.questions).toEqual([{ issueId: 'SA1', issueText: SA1.text, question: 'Giới hạn là bao nhiêu?', componentIds: [], requirementIds: [] }]);
      expect(RestructureOutput.safeParse(asked.result.output).success).toBe(true);
    });

    it('can be carried out in part, and says what was not', async () => {
      const { result } = await onComment({ addResponsibilities: [addResp({ issueIds: ['SA1'] })], declined: [{ issueId: 'SA1', reason: 'Đổi tên phải sửa bằng tay.', question: '' }] });
      expect(result.output.changes.map((c) => c.kind)).toEqual(['add_responsibility', 'decline']);
      expect(result.changed).toBe(true);
    });

    it('maps again what the reviewer changed by hand before it, also what was covered', async () => {
      // M5 is R2 AC1, covered by C1.R3, whose words the reviewer changed.
      const edited = { ...mapping, mappings: mapping.mappings.map((m) => (m.id === 'M5' ? { ...m, judgedBeforeEdit: true } : m)) };
      const m5 = { target: 'R2#1', status: 'covered', primaryResponsibilityIds: ['C1.R3'], supportingResponsibilityIds: [], uncovered: null };
      const fake = fakeLlm({ patch: patch({ updateRationales: [{ componentId: 'C3', boundaryRationale: 'b', reason: 'r', issueIds: ['SA1'] }] }), remap: { mappings: [m5] } });
      const result = await restructure(clinic, analysis, model, edited, interactions, characteristics, { answered, artefactDir: dir, issues: [SA1] }, fake.deps);
      expect((toProviderSchema(fake.calls[1]!.schema) as any).properties.mappings.items.properties.target.enum).toEqual(['R2', 'R2#1']);
      expect(result.output.mapping.mappings.find((m) => m.id === 'M5')).toEqual(mapping.mappings.find((m) => m.id === 'M5'));
    });

    it('may ask for a merge with a responsibility that rests on an assumed answer: it is made, and what is left rests on that answer too', async () => {
      const onAssumed = { ...model, components: model.components.map((c) => ({ ...c, responsibilities: c.responsibilities.map((r) => (r.id === 'C2.R3' ? { ...r, basis: 'unknown' as const } : r)) })) };
      const merged = async (issues: IssueRecord[]) => {
        const merge = { responsibilityId: 'C2.R3', intoResponsibilityId: 'C2.R1', text: 'Xác định người yêu cầu là ai, có vai trò gì, thuộc phòng khám nào và chặn bệnh nhân xem hồ sơ không phải của mình.', issueIds: issues.map((i) => i.id) };
        const fake = fakeLlm({ patch: patch({ mergeResponsibilities: [merge] }), remap: { mappings: [] } });
        return restructure(clinic, analysis, onAssumed, mapping, interactions, characteristics, { answered, artefactDir: dir, issues }, fake.deps);
      };
      const { output, findings } = await merged([SA1]);
      expect(output.changes.map((c) => [c.kind, c.subjectIds])).toEqual([['merge_responsibility', ['C2.R3', 'C2.R1', 'C2']]]);
      expect(output.model.components[1]!.responsibilities.map((r) => [r.id, r.basis])).toEqual([['C2.R1', 'unknown'], ['C2.R2', 'explicit']]);
      expect(byRule(findings, RULES.MERGE_ASSUMPTION)).toEqual([]);
      // Any other issue has to leave the two apart, as before.
      expect((await merged([{ id: 'CN1', source: 'concern', text: 'x' }])).output.changes.map((c) => c.kind)).toEqual(['decline']);
    });

    describe('may say a listed dependency anew', () => {
      const rel1 = model.relationships[0]!;
      const anew = { from: rel1.from, to: rel1.to, capability: 'Kiểm tra quyền xem hồ sơ và quyền đặt lịch thay bệnh nhân', requirementIds: ['R1', 'R4'], basis: 'explicit', rationale: 'Đặt lịch thay cũng phải theo quy tắc này.', issueIds: ['SA1'] };
      const linked = (result: { output: RestructureOutput }) => result.output.model.relationships;

      it('a pair that is linked already is reworded: its id, its ends and its mode stay', async () => {
        const { result } = await onComment({ addRelationships: [anew] });
        expect(linked(result)).toEqual([{ ...rel1, capability: anew.capability, sourceRequirementIds: ['R4', 'R1'], basis: 'explicit', rationale: anew.rationale }, ...model.relationships.slice(1)]);
        expect(result.output.changes).toEqual([{ id: 'CHG1', kind: 'edit_relationship', subjectIds: [rel1.id, rel1.from, rel1.to], reason: anew.rationale, issueIds: ['SA1'] }]);
        expect(result.output.openIssueIds).toEqual([]);
        expect(byRule(result.findings, RULES.REJECTED)).toEqual([]);
        expect(RestructureOutput.safeParse(result.output).success).toBe(true);
      });

      it('keeps the requirements it has beside the new ones: the prompt does not show which they are', async () => {
        const cited = async (requirementIds: string[]) => linked((await onComment({ addRelationships: [{ ...anew, requirementIds }] })).result)[0]!.sourceRequirementIds;
        expect(await cited([])).toEqual(rel1.sourceRequirementIds);
        expect(await cited(['R1'])).toEqual([...rel1.sourceRequirementIds, 'R1']);
      });

      it('stays when the same answer also drops it, and is reworded once', async () => {
        const { result } = await onComment({ addRelationships: [anew, { ...anew, capability: 'khác' }], dropRelationships: [{ relationshipId: rel1.id, reason: 'thay bằng bản mới', issueIds: ['SA1'] }] });
        expect(linked(result).map((r) => r.capability)).toEqual([anew.capability, ...model.relationships.slice(1).map((r) => r.capability)]);
        expect(result.output.changes.map((c) => c.kind)).toEqual(['edit_relationship']);
        expect(byRule(result.findings, RULES.REJECTED).map((f) => f.path)).toEqual(['/dropRelationships/0/relationshipId', '/addRelationships/1']);
      });

      it('in the same words it is no change', async () => {
        const { result } = await onComment({ addRelationships: [{ ...anew, capability: rel1.capability, requirementIds: rel1.sourceRequirementIds, basis: rel1.basis }] });
        expect(result).toMatchObject({ changed: false, output: { changes: [], openIssueIds: ['SA1'] } });
        expect(byRule(result.findings, RULES.REJECTED)).toHaveLength(1);
      });

      it('on any other issue the pair is refused, as before', async () => {
        const { result } = await run({ patch: patch({ addRelationships: [{ ...anew, issueIds: ['CN1'] }], declined: declineAll() }), remap: { mappings: [] } });
        expect(linked(result)).toEqual(model.relationships);
        expect(byRule(result.findings, RULES.REJECTED)).toHaveLength(1);
      });

      it('the pass after it, and the recheck, read what it was for and what it is for', async () => {
        const { result } = await onComment({ addRelationships: [anew] });
        expect(result.applied).toEqual([`reworded the dependency of Tra cứu dữ liệu on Kiểm soát truy cập for "${rel1.capability}": it is now for "${anew.capability}" (why: ${anew.rationale})`]);
      });
    });

    describe('may say a listed responsibility anew', () => {
      // C1.R1 is the first of the component that books; R1 and its criteria rest on it.
      const [c1] = model.components;
      const r1 = c1!.responsibilities[0]!;
      const anew = addResp({ componentId: r1.id, text: 'Nhận yêu cầu đặt lịch của bệnh nhân, hoặc của nhân viên đặt thay tại phòng khám của mình.', requirementIds: ['R1', 'R4'], basis: 'explicit', issueIds: ['SA1'] });

      it('its id and its component stay, and what rests on it is mapped again', async () => {
        const { result, calls } = await onComment({ addResponsibilities: [anew] });
        expect(result.output.model.components).toEqual([{ ...c1, responsibilities: [{ id: r1.id, text: anew.text, sourceRequirementIds: ['R1', 'R4'], basis: 'explicit' }, ...c1!.responsibilities.slice(1)] }, ...model.components.slice(1)]);
        expect(result.output.changes).toEqual([{ id: 'CHG1', kind: 'edit_responsibility', subjectIds: [r1.id, 'C1'], reason: anew.reason, issueIds: ['SA1'] }]);
        expect(byRule(result.findings, RULES.UNKNOWN_COMPONENT)).toEqual([]);
        const asked: string[] = (toProviderSchema(calls[1]!.schema) as any).properties.mappings.items.properties.target.enum;
        const restsOn = mapping.mappings.filter((m) => [...m.primaryResponsibilityIds, ...m.supportingResponsibilityIds].includes(r1.id)).map((m) => (m.target.criterionIndex === null ? m.target.requirementId : `${m.target.requirementId}#${m.target.criterionIndex + 1}`));
        expect(restsOn.length).toBeGreaterThan(0);
        for (const target of [...restsOn, 'R4']) expect(asked).toContain(target);
        expect(result.applied).toEqual([`reworded "${r1.text}" of Quản lý lịch hẹn: it now says "${anew.text}" (why: ${anew.reason})`]);
      });

      it('also when the record names no issue: a pass with a comment has no other', async () => {
        const { result } = await onComment({ addResponsibilities: [{ ...anew, issueIds: [] }] });
        expect(result.output.changes).toMatchObject([{ kind: 'edit_responsibility', subjectIds: [r1.id, 'C1'], issueIds: [] }]);
        expect(byRule(result.findings, RULES.NO_ISSUE)).toHaveLength(1);
      });

      it('without a requirement of its own it keeps those it has; said twice, the second is refused', async () => {
        const { result } = await onComment({ addResponsibilities: [{ ...anew, requirementIds: [], basis: 'inferred' }, { ...anew, text: 'khác' }] });
        expect(result.output.model.components[0]!.responsibilities[0]).toEqual({ ...r1, text: anew.text, basis: 'inferred' });
        expect(result.output.changes.map((c) => c.kind)).toEqual(['edit_responsibility']);
        expect(byRule(result.findings, RULES.REJECTED).map((f) => f.path)).toEqual(['/addResponsibilities/1/componentId']);
      });

      it('one that another is merged into by the same answer: its new words are those of the merge, which keeps the sources and the label of both', async () => {
        const [, r2, r3] = c1!.responsibilities;
        const onAssumed = { ...model, components: model.components.map((c) => ({ ...c, responsibilities: c.responsibilities.map((r) => (r.id === r3!.id ? { ...r, basis: 'unknown' as const } : r)) })) };
        const text = `${r2!.text} ${r3!.text}`;
        const merge = { responsibilityId: r3!.id, intoResponsibilityId: r2!.id, text: 'x', issueIds: ['SA1'] };
        const fake = fakeLlm({ patch: patch({ mergeResponsibilities: [merge], addResponsibilities: [{ ...anew, componentId: r2!.id, text }] }), remap: { mappings: [] } });
        const { output, findings } = await restructure(clinic, analysis, onAssumed, mapping, interactions, characteristics, { answered, artefactDir: dir, issues: [SA1] }, fake.deps);
        expect(output.changes.map((c) => c.kind)).toEqual(['merge_responsibility']);
        const left = output.model.components[0]!.responsibilities.find((r) => r.id === r2!.id)!;
        expect(left).toEqual({ id: r2!.id, text, sourceRequirementIds: [...new Set([...r2!.sourceRequirementIds, ...r3!.sourceRequirementIds])], basis: 'unknown' });
        expect(byRule(findings, RULES.REJECTED)).toEqual([]);
      });

      it('the answer may name one only on a comment; on any other issue it is no component', async () => {
        const holders = (issues: IssueRecord[]) => run({ patch: patch({ declined: issues.map((i) => decline(i.id)) }) }, { issues }).then(({ calls }) => (toProviderSchema(calls[0]!.schema) as any).properties.addResponsibilities.items.properties.componentId.enum as string[]);
        expect(await holders([SA1])).toContain(r1.id);
        expect(await holders([{ id: 'CN1', source: 'concern', text: 'x' }])).not.toContain(r1.id);
        const { result } = await run({ patch: patch({ addResponsibilities: [{ ...anew, issueIds: ['CN1'] }], declined: declineAll() }) });
        expect(result.output.model).toEqual(model);
        expect(byRule(result.findings, RULES.UNKNOWN_COMPONENT)).toHaveLength(1);
      });
    });

    it('is an instruction: the rules say so, only when there is one', () => {
      const [system] = buildPatchMessages(clinic, { answered }, analysis, model, [SA1]);
      const rules = system!.content.split('\n').filter((l) => l.includes('An issue marked `reviewer`') || l.includes('an issue marked `reviewer`')).join('\n');
      for (const phrase of [
        'is an instruction of the Solution Architect', 'every change it asks for, and no change it does not ask for', '`Settled in earlier passes`', '`Changed in earlier passes`',
        'when it asks for such a merge, make it', 'holds where an earlier answer says otherwise', 'only when it contradicts a requirement or an acceptance criterion', 'say which one, by its id', 'cannot be carried out without a business fact', 'has to be edited by hand',
      ]) expect(rules).toContain(phrase);
      const anew = system!.content.split('\n').find((l) => l.includes('two lists may also name a listed record'))!;
      for (const phrase of ['leave none that contradicts the instruction', 'the id of the responsibility', 'a pair that is linked already', 'what still holds included', 'out of `dropRelationships`']) expect(anew).toContain(phrase);
    });

    it('a run without one sends byte for byte what it sent before there were any, so a stored reply still replays', () => {
      // Digests of what the code of 2026-12-28 (commit 236fecf) sent for these inputs.
      const sha = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
      const issues = collectIssues(analysis, model, mapping, interactions, characteristics);
      const settled: SettledIssue[] = [
        { issueId: 'CN7', source: 'concern', issueText: 'x', decision: 'ask_ba', reason: 'r', question: 'q?' }, { issueId: 'S9', source: 'scenario', issueText: 'y', decision: 'decline', reason: 'r', question: null },
      ];
      const messages = buildPatchMessages(clinic, { answered }, analysis, model, issues, settled, ['added x']);
      expect(sha(messages[0]!.content)).toBe('af0efe493363ea526c7b9d64ac90994b3f31cc1dc232d594bf93acdc9ea47b85');
      expect(sha(messages)).toBe('ea71fee40dbf22eecf3cfb65fedd6498766737cd0f903c9c4d81294ced124c40');
      expect(sha(buildRemapMessages(clinic, { answered }, analysis, model, ['R2', 'R2#1']))).toBe('ce7ed5ed08ba91a7139f5908bef0d95576e9bd1f9838eaab0f8369327e2da31d');
      const schema = buildPatchSchema({
        componentIds: components.map((c) => c.id), operationIds: analysis.operations.map((o) => o.id), responsibilityIds: components.flatMap((c) => c.responsibilities.map((r) => r.id)),
        relationshipIds: model.relationships.map((r) => r.id), requirementIds: [...clinic.functional_requirements, ...clinic.non_functional_requirements, ...clinic.constraints].map((r) => r.id), issueIds: issues.map((i) => i.id),
      });
      expect(sha(toProviderSchema(schema))).toBe('491f608515e92f7975c2edd8efedb2ce22498686225b4b8e0d9943e7d11d44e5');
    });
  });

  it('gives a new component, responsibility and dependency no id that an earlier pass took out of the model', async () => {
    const issueIds = ['CN1'];
    const lists = patch({
      newComponents: [{ key: 'N1', name: 'Tra cứu của nhân viên', kind: 'component', purpose: 'p', boundaryRationale: 'b', reason: 'r', issueIds }],
      addResponsibilities: [addResp()],
      addRelationships: [{ from: 'C2', to: 'C1', capability: 'c', requirementIds: ['R2'], basis: 'inferred', rationale: 'r', issueIds }],
      declined: declineAll(),
    });
    const { result } = await run({ patch: lists, remap: { mappings: [] } }, { retired: ['C4', 'C1.R5', 'REL4'] });
    expect(result.output.changes.slice(0, 3).map((c) => c.subjectIds[0])).toEqual(['C5', 'C1.R6', 'REL5']);
    expect(byRule(result.findings, RULES.REJECTED)).toEqual([]);
    expect(readOut('input.json').retired).toEqual(['C4', 'C1.R5', 'REL4']);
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
    expect(result.output.questions).toEqual([{ issueId: 'CN1', issueText: expect.any(String), question: 'Nhân viên có được hủy lịch thay bệnh nhân không?', componentIds: ['C1'], requirementIds: ['R2'] }]);
    expect(result.output.openIssueIds).toEqual([]);
  });

  it('a question says what its issue is about: the components of the record, and the requirements it cites', async () => {
    // All 101 questions of the 30 runs of 2026-12-27 lost both: the ids of the issues mean something else on a later revision.
    const proposal = (id: string, targetComponentId: string | null) => ({ id, componentId: 'C3', operationIds: ['OP4'], targetComponentId, characteristicIds: ['CH3'], reason: 'r', benefit: 'b', tradeoffs: [], assumptions: [] });
    const ask = (issueId: string) => ({ issueId, reason: 'Input không nói.', question: `Hỏi về ${issueId}?` });
    const fake = fakeLlm({ patch: patch({ declined: ['CN1', 'S3', 'S4', 'P1', 'P2', 'M4'].map(ask) }) });
    const result = await restructure(clinic, analysis, model, mapping, interactions, { ...characteristics, proposals: [proposal('P1', null), proposal('P2', 'C2')] }, { answered, artefactDir: dir }, fake.deps);
    expect(result.output.questions.map((q) => [q.issueId, q.componentIds, q.requirementIds])).toEqual([
      ['CN1', ['C1'], ['R2']],
      // R2 and two of its criteria: the requirement once.
      ['S3', ['C1', 'C2'], ['R2']],
      ['S4', ['C1', 'C2'], ['R2']],
      ['P1', ['C3'], []],
      ['P2', ['C3', 'C2'], []],
      ['M4', ['C1'], ['R2']],
    ]);
    expect(RestructureOutput.safeParse(result.output).success).toBe(true);
    // Runs stored before have neither list.
    const { componentIds: _c, requirementIds: _r, ...stored } = result.output.questions[0]!;
    expect(RestructureOutput.safeParse({ ...result.output, questions: [stored] }).success).toBe(true);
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
