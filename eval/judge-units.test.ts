import { describe, expect, it } from 'vitest';
import { buildTasks, type JudgeMaterial, MAX_UNITS } from './judge-units.js';

const responsibility = (id: string, basis: string, cites: string[]) => ({ id, text: `does ${id}`, sourceRequirementIds: cites, basis });

const material = (): JudgeMaterial => ({
  input: {
    title: 'Library', context: 'A library lends copies.', actors: ['Member'],
    functional_requirements: [{ id: 'L1', title: 'Borrow', text: 'A member can borrow a copy.', acceptance_criteria: ['One loan per copy.'] }],
    non_functional_requirements: [{ id: 'L3', title: 'Fast', text: 'Search answers in 1 second.', acceptance_criteria: [] }],
    constraints: [{ id: 'L4', title: 'Own server', text: 'Runs on the library server.', acceptance_criteria: [] }],
  },
  answers: [
    { requirementIds: ['L1'], question: 'Who borrows?', answer: 'Members only.', assumed: false },
    { requirementIds: ['L1'], question: 'How long?', answer: '14 days.', assumed: true },
  ],
  model: {
    components: [
      { id: 'C1', name: 'Loans', kind: 'component', purpose: 'Lend copies.', boundaryRationale: null, responsibilities: [responsibility('C1.R1', 'explicit', ['L1']), responsibility('C1.R2', 'unknown', ['L1']), responsibility('C1.R3', 'inferred', [])] },
      { id: 'C2', name: 'Catalogue', kind: 'component', purpose: 'Keep copies.', boundaryRationale: null, responsibilities: [responsibility('C2.R1', 'explicit', ['L9'])] },
      { id: 'C3', name: 'Empty', kind: 'component', purpose: 'Nothing yet.', boundaryRationale: null, responsibilities: [] },
      { id: 'X1', name: 'National catalogue', kind: 'external_system', purpose: 'Supplies records.', boundaryRationale: null, responsibilities: [responsibility('X1.R1', 'explicit', ['L1'])] },
    ],
    relationships: [{ id: 'REL1', from: 'C1', to: 'C2', capability: 'look up a copy', sourceRequirementIds: ['L1'], basis: 'inferred', mode: 'sync', rationale: null }],
  },
  deployment: {
    facts: [
      { id: 'F1', requirementId: 'L4', kind: 'location', appliesTo: 'system', statement: 'Runs on the library server.', basis: 'explicit', review: 'proposed' },
      { id: 'F2', requirementId: 'L3', kind: 'none', appliesTo: 'system', statement: 'Nothing about deployment.', basis: 'explicit', review: 'proposed' },
      { id: 'F3', requirementId: 'L4', kind: 'runtime', appliesTo: 'system', statement: 'Runs on Java.', basis: 'explicit', review: 'rejected' },
    ],
    model: {
      environment: { id: 'ENV1', name: 'Library', kind: 'local', factIds: ['F1'], basis: 'explicit' },
      nodes: [{ id: 'N1', name: 'Library server', kind: 'unknown', parentId: null, factIds: ['F1'], basis: 'explicit', origin: 'default', reason: 'F1 names it.' }],
      artifacts: [{ id: 'A1', name: 'Lending unit', kind: 'deployable_unit', manifests: ['C1', 'C2'], dataIds: [], quantumId: 'Q1', factIds: [] }],
      deployments: [{ artifactId: 'A1', nodeId: 'N1', basis: 'inferred', reason: 'Only node.', factIds: [] }],
      paths: [],
    },
    findings: [{ ruleId: 'STEP14-PROVISIONAL', severity: 'warning', message: 'Unreviewed facts.' }],
    quanta: [{ id: 'Q1', name: 'Lending', componentIds: ['C1', 'C2'], style: 'modular_monolith', distribution: 'single_node' }],
    stores: [{ id: 'D1', name: 'Loans' }],
  },
});

const unitsOf = (id: string, m = material()) => buildTasks(m).filter((t) => t.criterion.id === id).flatMap((t) => t.units.map((u) => u.id));

describe('judge tasks', () => {
  it('judges the citation only of records that claim support and cite a requirement of the input', () => {
    expect(unitsOf('C1')).toEqual(['C1.R1', 'X1.R1', 'REL1']);
    expect(unitsOf('C2')).toEqual(['C1.R1', 'C1.R3', 'C2.R1', 'X1.R1', 'REL1']);
  });

  it('takes functional requirements, internal components with responsibilities and their pairs', () => {
    expect(unitsOf('C3')).toEqual(['L1']);
    expect(unitsOf('C4')).toEqual(['C1', 'C2']);
    expect(unitsOf('C5')).toEqual(['C1+C2']);
    expect(unitsOf('C6')).toEqual(['REL1']);
    expect(unitsOf('C7')).toEqual(['C1', 'C2', 'C3', 'X1']);
  });

  it('leaves `none` and rejected facts out of the fact criteria, and asks completeness of every NFR and constraint', () => {
    expect(unitsOf('D1')).toEqual(['F1']);
    expect(unitsOf('D3')).toEqual(['F1']);
    expect(unitsOf('D2')).toEqual(['L3', 'L4']);
    expect(unitsOf('D4')).toEqual(['N1']);
    expect(unitsOf('D5')).toEqual(['A1@N1']);
  });

  it('gives a task only the sources its units name, and keeps answers and assumed answers apart', () => {
    const c1 = buildTasks(material()).find((t) => t.task === 'C1')!;
    expect(Object.keys(c1.sources)).toEqual(['requirement:L1']);
    expect(c1.sources['requirement:L1']).toContain('Answers of the Solution Architect about this requirement:\n- Question: Who borrows? Answer: Members only.');
    expect(c1.sources['requirement:L1']).toContain('(NOT given by the Solution Architect):\n- Question: How long? Assumed answer: 14 days.');
    expect(c1.criterion.issues).toHaveProperty('other');
    expect(c1.criterion.definitions.length).toBe(2);
    expect(JSON.stringify(c1)).not.toMatch(/rejected|Runs on Java/);
  });

  it('builds no task for a diagram the run does not have, and honours `only`', () => {
    const m = { ...material(), deployment: null };
    expect(buildTasks(m).map((t) => t.task)).toEqual(['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7']);
    expect(buildTasks(material(), ['C3', 'D4']).map((t) => t.task)).toEqual(['C3', 'D4']);
  });

  it('splits a criterion with many units', () => {
    const m = material();
    m.model!.components[0].responsibilities = Array.from({ length: MAX_UNITS + 5 }, (_, i) => responsibility(`C1.R${i + 1}`, 'explicit', ['L1']));
    const tasks = buildTasks(m, ['C2']);
    expect(tasks.map((t) => [t.task, t.units.length])).toEqual([['C2.1', MAX_UNITS], ['C2.2', 8]]);
  });
});
