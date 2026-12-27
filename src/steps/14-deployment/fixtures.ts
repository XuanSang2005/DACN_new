import { readFileSync } from 'node:fs';
import type { DeploymentFact, DeploymentInput } from './contract.js';
import { basisOf } from './derive.js';

// Test inputs of stage 4.8, built from the gold files of the cases plus what stages 4.5–4.7 would hand over.
// Clinic: the components of the accepted revision 2 of run clinic/2026-12-03T16-51-06-859Z (C4 split out of
// the gold model by step 7), the 4.5 selection [[C1],[C2,C3],[C4]], one sync call connector Q2 → Q3 (REL2, REL3)
// and step 1's later question I7 with its assumed answer. Mama-crm: the gold components, two quanta (campaign
// configuration, campaign runtime) and the sync call REL1 between them. No file here is an expected output.

const ROOT = new URL('../../../', import.meta.url);
const readJson = (path: string): any => JSON.parse(readFileSync(new URL(`cases/${path}`, ROOT), 'utf8'));

function storesOf(analysis: any, components: any[]): DeploymentInput['stores'] {
  const holder = new Map<string, string>();
  for (const c of components) for (const op of c.operationIds ?? []) if (!holder.has(op)) holder.set(op, c.id);
  return analysis.data.flatMap((d: any) => {
    const componentIds = [...new Set([...d.readBy, ...d.writtenBy].map((op: string) => holder.get(op)).filter((c): c is string => !!c))];
    return componentIds.length ? [{ id: d.id, name: d.name, componentIds, policy: d.policy ?? 'unknown' }] : [];
  });
}

const characteristicsOf = (gold: any): DeploymentInput['characteristics'] => gold.output.characteristics.map((c: any) => ({
  id: c.id, quality: c.quality, name: c.name, sourceRequirementIds: c.sourceRequirementIds, componentIds: c.componentIds, goal: c.goal, conditions: c.conditions,
}));

export function clinicInput(): DeploymentInput {
  const components: DeploymentInput['components'] = [
    { id: 'C1', name: 'Quản lý lịch hẹn', kind: 'component', basis: 'explicit', requirementIds: ['R1', 'R2'] },
    { id: 'C2', name: 'Hồ sơ bệnh nhân', kind: 'component', basis: 'explicit', requirementIds: ['R4'] },
    { id: 'C3', name: 'Dữ liệu phòng khám', kind: 'component', basis: 'explicit', requirementIds: ['R4'] },
    { id: 'C4', name: 'Kiểm soát phạm vi truy cập', kind: 'component', basis: 'explicit', requirementIds: ['R4'] },
  ];
  const stores = [
    { id: 'D1', name: 'Slot', componentIds: ['C1'], policy: 'keep_shared' },
    { id: 'D2', name: 'Lịch hẹn', componentIds: ['C1'], policy: 'keep_shared' },
    { id: 'D3', name: 'Lịch sử hủy', componentIds: ['C1'], policy: 'splittable' },
    { id: 'D4', name: 'Hồ sơ', componentIds: ['C2'], policy: 'splittable' },
    { id: 'D5', name: 'Dữ liệu phòng khám', componentIds: ['C3'], policy: 'splittable' },
  ];
  return {
    input: readJson('clinic/input.json'),
    components,
    relationships: [{ id: 'REL2', from: 'C2', to: 'C4' }, { id: 'REL3', from: 'C3', to: 'C4' }],
    characteristics: characteristicsOf(readJson('clinic/gold/6-characteristics.json')),
    laterQuestions: [{
      id: 'I7', requirementIds: ['R3'], question: 'Tải dự kiến khi vận hành là bao nhiêu?', answer: null,
      assumedAnswer: 'Chưa biết tải vận hành; chỉ dùng điều kiện kiểm thử R3 là 50 người dùng đồng thời trong 30 phút.',
    }],
    quanta: [
      { id: 'Q1', componentIds: ['C1'], name: 'Quản lý lịch hẹn', style: 'unknown', distribution: 'unknown' },
      { id: 'Q2', componentIds: ['C2', 'C3'], name: 'Hồ sơ bệnh nhân · Dữ liệu phòng khám', style: 'unknown', distribution: 'unknown' },
      { id: 'Q3', componentIds: ['C4'], name: 'Kiểm soát phạm vi truy cập', style: 'unknown', distribution: 'unknown' },
    ],
    connectors: [{
      id: 'X1', fromQuantum: 'Q2', toQuantum: 'Q3', communication: 'sync', consistency: 'unknown', coordination: 'unknown', kind: 'call',
      relationshipIds: ['REL2', 'REL3'], edgeIds: ['REL2', 'REL3'], storeIds: [], sourceRequirementIds: ['R4'], basis: 'inferred',
    }],
    stores,
  };
}

export function mamaInput(): DeploymentInput {
  const step3 = readJson('mama-crm/gold/3-components.json').output.components;
  const components: DeploymentInput['components'] = step3.map((c: any) => ({
    id: c.id, name: c.name, kind: c.kind, basis: basisOf(c.responsibilities), requirementIds: [...new Set(c.responsibilities.flatMap((r: any) => r.sourceRequirementIds))],
  }));
  const internal = components.filter((c) => c.kind !== 'external_system').map((c) => c.id);
  return {
    input: readJson('mama-crm/input.json'),
    components,
    relationships: readJson('mama-crm/gold/5-interactions.json').output.relationships.map((r: any) => ({ id: r.id, from: r.from, to: r.to, capability: r.capability, requirementIds: r.sourceRequirementIds })),
    characteristics: characteristicsOf(readJson('mama-crm/gold/6-characteristics.json')),
    laterQuestions: [],
    quanta: [
      { id: 'Q1', componentIds: ['C1'], name: 'Campaign configuration', style: 'unknown', distribution: 'unknown' },
      { id: 'Q2', componentIds: internal.filter((id) => id !== 'C1'), name: 'Campaign runtime', style: 'unknown', distribution: 'unknown' },
    ],
    connectors: [{
      id: 'X1', fromQuantum: 'Q2', toQuantum: 'Q1', communication: 'sync', kind: 'call', relationshipIds: ['REL1'], storeIds: [], sourceRequirementIds: [],
    }],
    stores: storesOf(readJson('mama-crm/gold/2-workflows.json').analysis, step3),
  };
}

const fact = (id: string, requirementId: string | null, kind: DeploymentFact['kind'], appliesTo: string, statement: string, basis: DeploymentFact['basis'] = 'explicit'): DeploymentFact =>
  ({ id, requirementId, kind, appliesTo, statement, basis, review: 'proposed' });

/** Facts a reader takes from clinic: R5 local + residency, R3 load, I7 load on an assumed answer, R4 nothing. */
export const clinicFacts = (): DeploymentFact[] => [
  fact('F1', 'R5', 'location', 'system', 'App và database chạy local.'),
  fact('F2', 'R5', 'data_residency', 'D2', 'Dữ liệu lịch hẹn không gửi ra ngoài.'),
  fact('F3', 'R3', 'load', 'system', 'Server p95 không quá 2 giây với 50 người dùng đồng thời trong 30 phút.'),
  fact('F4', 'R3', 'load', 'system', 'Tải vận hành chưa biết; chỉ có điều kiện kiểm thử 50 người dùng.', 'unknown'),
  fact('F5', 'R4', 'none', 'system', 'Phân quyền xem dữ liệu không nói gì về triển khai.'),
];

/** Facts a reader takes from mama-crm: VM per campaign, Oracle, Java, Linux, configuration client, operator. */
export const mamaFacts = (): DeploymentFact[] => [
  fact('F1', 'CON-010', 'isolation', 'system', 'Every campaign instance runs in its own virtual machine.'),
  fact('F2', 'CON-003', 'database_product', 'system', 'Campaign data is stored in Oracle Database.'),
  fact('F3', 'CON-002', 'runtime', 'system', 'The system runs on a Java runtime newer than 1.6.'),
  fact('F4', 'CON-004', 'operating_system', 'system', 'The system runs on Linux, preferably hardened Red Hat Enterprise Linux.'),
  fact('F5', 'CON-012', 'client', 'Q1', 'Campaigns are configured through a custom Eclipse plug-in or a browser.'),
  fact('F6', 'CON-013', 'location', 'system', 'The system is operated exclusively by InDAC.'),
];
