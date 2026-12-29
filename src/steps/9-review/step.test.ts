import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ComponentsOutput } from '../../contracts/components.js';
import { Finding } from '../../contracts/finding.js';
import { InteractionsOutput } from '../../contracts/interactions.js';
import { MappingOutput, MappingRecord } from '../../contracts/mapping.js';
import { ChangeRecord, RestructuredModel } from '../../contracts/restructure.js';
import { CommentRequest, EditsRequest, type ReviewedPackage, ReviewerEdit } from './contract.js';
import { RULES } from './rules.js';
import { applyEdits, currentDecision, type EditContext, review } from './step.js';

const NOW = new Date('2026-11-19T10:00:00.000Z');
const clean: ReviewedPackage = { revision: 1, rendered: true, stopped: 'no_issues', openIssueIds: [] };
const open: ReviewedPackage = { revision: 2, rendered: true, stopped: 'limit', openIssueIds: ['CN1', 'S4'] };
const rules = (findings: { ruleId: string }[]) => findings.map((f) => f.ruleId);

describe('9-review', () => {
  it('records an accept of the drawn revision with an id and no finding', () => {
    const r = review([], { revision: 1, decision: 'accept', comment: '  ' }, clean, NOW);
    expect(r.ok).toBe(true);
    expect(r.record).toEqual({ id: 'V1', revision: 1, decision: 'accept', comment: null, reviewedAt: NOW.toISOString(), stopped: 'no_issues', openIssueIds: [] });
    expect(r.reviews).toEqual([r.record]);
    expect(r.findings).toEqual([]);
  });

  it('blocks a malformed request and records nothing', () => {
    const r = review([], { revision: 1, decision: 'maybe' }, clean, NOW);
    expect(r.ok).toBe(false);
    expect(r.record).toBeNull();
    expect(new Set(rules(r.findings))).toEqual(new Set([RULES.SCHEMA]));
  });

  it('blocks a decision on a revision that was not drawn', () => {
    expect(rules(review([], { revision: 0, decision: 'accept', comment: '' }, clean, NOW).findings)).toEqual([RULES.NOT_RENDERED]);
    expect(rules(review([], { revision: 1, decision: 'accept', comment: '' }, { ...clean, rendered: false }, NOW).findings)).toEqual([RULES.NOT_RENDERED]);
  });

  it('warns on a reject without comment and on an accept with open issues, but records both', () => {
    const reject = review([], { revision: 2, decision: 'reject', comment: '' }, open, NOW);
    expect(reject.ok).toBe(true);
    expect(rules(reject.findings)).toEqual([RULES.REJECT_NO_COMMENT]);

    const accept = review(reject.reviews, { revision: 2, decision: 'accept', comment: 'CN1 sẽ hỏi Solution Architect sau' }, open, NOW);
    expect(accept.ok).toBe(true);
    expect(accept.record?.openIssueIds).toEqual(['CN1', 'S4']);
    expect(rules(accept.findings)).toEqual([RULES.ACCEPT_WITH_OPEN_ISSUES, RULES.SUPERSEDES]);
  });

  it('does not speak of open issues when the loop settled every one of them, but still says that a loop was cut off', () => {
    const accept = (pkg: ReviewedPackage) => rules(review([], { revision: 2, decision: 'accept', comment: '' }, pkg, NOW).findings);
    expect(accept({ ...open, stopped: 'settled', openIssueIds: [] })).toEqual([]);
    expect(accept({ ...open, stopped: 'blocked', openIssueIds: [] })).toEqual([RULES.ACCEPT_WITH_OPEN_ISSUES]);
    expect(accept({ ...open, stopped: 'no_progress' })).toEqual([RULES.ACCEPT_WITH_OPEN_ISSUES]);
  });

  it('a revision the reviewer made was not cut off by the loop: only its open issues are worth a word', () => {
    const accept = (openIssueIds: string[]) => review([], { revision: 2, decision: 'accept', comment: '' }, { ...open, stopped: 'reviewer', openIssueIds }, NOW).findings;
    expect(accept([])).toEqual([]);
    expect(accept(['S4'])).toMatchObject([{ ruleId: RULES.ACCEPT_WITH_OPEN_ISSUES, message: 'decision accepts a revision the reviewer changed, with 1 open issue(s); they stay open.' }]);
  });

  it('appends without changing earlier records; the latest record holds', () => {
    const first = review([], { revision: 1, decision: 'reject', comment: 'Tách thanh toán ra' }, clean, NOW);
    const frozen = structuredClone(first.reviews);
    const second = review(first.reviews, { revision: 1, decision: 'accept', comment: '' }, clean, NOW);
    expect(first.reviews).toEqual(frozen);
    expect(second.reviews.map((r) => r.id)).toEqual(['V1', 'V2']);
    expect(second.reviews[0]).toEqual(frozen[0]);
    expect(currentDecision(second.reviews, 1)?.id).toBe('V2');
    expect(currentDecision(second.reviews, 0)).toBeNull();
  });
});

// ------------------------------------------------------------------ the reviewer changes the model (ADR 0023)

const gold = (name: string): any => JSON.parse(readFileSync(new URL(`../../../cases/clinic/gold/${name}.json`, import.meta.url), 'utf8')).output;
const { components } = ComponentsOutput.parse(gold('3-components'));
const { relationships } = InteractionsOutput.parse(gold('5-interactions'));
const { mappings } = MappingOutput.parse(gold('4-mapping'));
const model: RestructuredModel = { revision: 1, components, relationships };
const context: EditContext = { operations: new Map([['OP1', 'Đặt lịch'], ['OP2', 'Hủy lịch'], ['OP3', 'Xem hồ sơ'], ['OP4', 'Xem dữ liệu phòng khám']]), requirementIds: new Set(['R1', 'R2', 'R3', 'R4', 'R5']), retired: [] };

function deepFreeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    for (const v of Object.values(value)) deepFreeze(v);
    Object.freeze(value);
  }
  return value;
}
deepFreeze(model);
deepFreeze(mappings);

const edit = (edits: ReviewerEdit[], o: Partial<EditContext> = {}, from = model) => applyEdits(edits, from, mappings, { ...context, ...o });
const comp = (m: RestructuredModel, id: string) => m.components.find((c) => c.id === id)!;
const resp = (m: RestructuredModel, id: string) => m.components.flatMap((c) => c.responsibilities).find((r) => r.id === id);
const target = (list: readonly MappingRecord[], id: string) => list.find((m) => m.id === id)!;
/** What each refused edit is told: rule, path and message. */
const refused = (edits: ReviewerEdit[], o: Partial<EditContext> = {}, from = model) => {
  const r = edit(edits, o, from);
  expect(r).toMatchObject({ ok: false, model: from, changes: [], mappings, reopened: [] });
  for (const f of r.findings) expect(f.severity).toBe('blocking');
  return r.findings.map((f) => [f.ruleId, f.path]);
};
const NEW: ReviewerEdit = { op: 'add_component', key: 'NEW1', name: 'Thông báo', purpose: 'Báo cho bệnh nhân.', kind: 'component' };
const addResp = (o: Partial<Extract<ReviewerEdit, { op: 'add_responsibility' }>> = {}): ReviewerEdit => ({ op: 'add_responsibility', componentId: 'C1', text: 'Chỉ bệnh nhân hủy lịch của mình.', sourceRequirementIds: ['R2'], basis: 'explicit', ...o });
const editResp = (responsibilityId: string, o: Partial<Extract<ReviewerEdit, { op: 'edit_responsibility' }>>): ReviewerEdit => ({ op: 'edit_responsibility', responsibilityId, text: null, sourceRequirementIds: null, basis: null, ...o });
const addRel = (o: Partial<Extract<ReviewerEdit, { op: 'add_relationship' }>> = {}): ReviewerEdit => ({ op: 'add_relationship', from: 'C1', to: 'C3', capability: 'lịch đã đặt', mode: 'async', sourceRequirementIds: ['R4'], basis: 'inferred', ...o });
const editRel = (relationshipId: string, o: Partial<Extract<ReviewerEdit, { op: 'edit_relationship' }>>): ReviewerEdit => ({ op: 'edit_relationship', relationshipId, capability: null, mode: null, sourceRequirementIds: null, basis: null, ...o });

describe('what the reviewer may send', () => {
  it('the wrong shape is no edit: an unknown operation, a key that is not NEW<n>, nothing to change, a new record nobody confirmed', () => {
    const bad = [
      { op: 'rename' }, { ...NEW, key: 'N1' }, { ...NEW, name: ' ' }, { ...NEW, kind: 'service' }, { op: 'edit_component', componentId: 'C1', name: null, purpose: null }, editResp('C1.R1', {}), editRel('REL1', {}),
      { ...addResp(), basis: 'unknown' }, { ...addRel(), basis: 'unknown' }, { op: 'drop_relationship', relationshipId: 'REL1', extra: 1 },
    ];
    for (const e of bad) expect(ReviewerEdit.safeParse(e).success, JSON.stringify(e)).toBe(false);
    for (const e of [NEW, addResp(), addRel(), editResp('C1.R1', { basis: 'unknown' }), editRel('REL1', { sourceRequirementIds: [] })]) expect(ReviewerEdit.safeParse(e).success, JSON.stringify(e)).toBe(true);
  });

  it('every text is one line: it goes into a table of the diagram', () => {
    expect(ReviewerEdit.parse({ ...NEW, name: ' Thông\n báo ', purpose: 'Báo\n\ncho bệnh nhân.' })).toMatchObject({ name: 'Thông báo', purpose: 'Báo cho bệnh nhân.' });
    expect(CommentRequest.parse({ base: 0, comment: ' Một.\nHai. ' }).comment).toBe('Một.\nHai.');
  });

  it('a list has 1 to 200 edits and a note, a comment has words', () => {
    const request = (o: object) => EditsRequest.safeParse({ base: 1, note: 'Tách ra.', edits: [NEW], ...o }).success;
    expect([request({}), request({ edits: [] }), request({ edits: Array(201).fill(NEW) }), request({ note: ' ' }), request({ note: 'x'.repeat(4001) }), request({ base: -1 }), request({ actor: 'me' })]).toEqual([true, false, false, false, false, false, false]);
    expect([' ', 'x'.repeat(4001), 'Tách ra.'].map((comment) => CommentRequest.safeParse({ base: 0, comment }).success)).toEqual([false, false, true]);
  });
});

describe('applyEdits: every edit, applied', () => {
  it('adds a component, and later edits of the list name it by its key', () => {
    const r = edit([NEW, { op: 'move_operation', operationId: 'OP4', to: 'NEW1' }, { op: 'move_responsibility', responsibilityId: 'C3.R2', to: 'NEW1' }, addResp({ componentId: 'NEW1' }), addRel({ from: 'NEW1', to: 'C2' })]);
    expect(r).toMatchObject({ ok: true, findings: [], model: { revision: 2 } });
    expect(comp(r.model, 'C4')).toEqual({
      id: 'C4', name: 'Thông báo', kind: 'component', purpose: 'Báo cho bệnh nhân.', boundaryRationale: null, operationIds: ['OP4'],
      responsibilities: [components[2]!.responsibilities[1], { id: 'C4.R1', text: 'Chỉ bệnh nhân hủy lịch của mình.', sourceRequirementIds: ['R2'], basis: 'explicit' }],
    });
    expect(r.model.relationships.at(-1)).toEqual({ id: 'REL4', from: 'C4', to: 'C2', capability: 'lịch đã đặt', sourceRequirementIds: ['R4'], basis: 'inferred', mode: 'async', rationale: null, operationIds: [], workflowIds: [] });
    expect(r.changes.map((c) => [c.id, c.kind, c.subjectIds])).toEqual([
      ['CHG1', 'add_component', ['C4']], ['CHG2', 'move_operation', ['OP4', 'C4', 'C3']], ['CHG3', 'move_responsibility', ['C3.R2', 'C4', 'C3']], ['CHG4', 'add_responsibility', ['C4.R1', 'C4']], ['CHG5', 'add_relationship', ['REL4', 'C4', 'C2']],
    ]);
  });

  it('says every change in plain words, what was before too: the pass after it reads them, and so does the reviewer', () => {
    const r = edit([
      NEW, { op: 'edit_component', componentId: 'C1', name: 'Lịch hẹn', purpose: 'Giữ lịch.' }, { op: 'move_operation', operationId: 'OP4', to: 'NEW1' }, { op: 'move_responsibility', responsibilityId: 'C3.R2', to: 'C2' },
      addResp({ sourceRequirementIds: [], basis: 'inferred' }), editResp('C1.R2', { text: 'Báo xung đột.' }), editResp('C2.R3', { basis: 'explicit', sourceRequirementIds: ['R4', 'R2'] }), { op: 'remove_responsibility', responsibilityId: 'C1.R4' },
      addRel(), editRel('REL3', { capability: 'đọc lịch', mode: 'sync', basis: 'inferred' }), { op: 'drop_relationship', relationshipId: 'REL1' },
    ]);
    expect(r.ok).toBe(true);
    expect(r.changes.map((c) => c.reason)).toEqual([
      'Added the component "Thông báo": Báo cho bệnh nhân.',
      'Renamed the component "Quản lý lịch hẹn" to "Lịch hẹn". Gave it another purpose: "Giữ lịch."',
      'Moved the operation "Xem dữ liệu phòng khám" from "Tra cứu dữ liệu" to "Thông báo".',
      'Moved "Cho nhân viên xem dữ liệu của phòng khám mình." from "Tra cứu dữ liệu" to "Kiểm soát truy cập".',
      'Added to "Lịch hẹn": "Chỉ bệnh nhân hủy lịch của mình." (inferred, on no requirement).',
      'Changed "Trả phản hồi xung đột chỉ rõ slot khi slot đã có lịch được xác nhận." of "Lịch hẹn" to "Báo xung đột."',
      'Changed "Xác định người yêu cầu là ai, có vai trò gì và thuộc phòng khám nào." of "Kiểm soát truy cập": basis inferred to explicit; rests on R4, R2 instead of R4.',
      'Removed from "Lịch hẹn": "Giải phóng slot khi hủy lịch và giữ trạng thái lịch và slot nhất quán."',
      'Added a dependency of "Lịch hẹn" on "Tra cứu dữ liệu" for "lịch đã đặt" (async; inferred, on R4).',
      'Changed the dependency of "Tra cứu dữ liệu" on "Lịch hẹn" for "đọc lịch hẹn để hiển thị": capability "đọc lịch"; mode unknown to sync; basis unknown to inferred.',
      'Dropped the dependency of "Tra cứu dữ liệu" on "Kiểm soát truy cập" for "kiểm tra quyền xem dữ liệu".',
    ]);
    for (const c of r.changes) expect(ChangeRecord.safeParse(c).success).toBe(true);
    expect(r.changes.every((c) => c.issueIds.length === 0)).toBe(true);
    expect(RestructuredModel.safeParse(r.model).success).toBe(true);
  });

  it('merges a component into another: everything goes along, and each dependency that is dropped says why', () => {
    const r = edit([{ op: 'merge_component', componentId: 'C3', into: 'C1' }]);
    expect(r.ok).toBe(true);
    expect(r.model.components.map((c) => c.id)).toEqual(['C1', 'C2']);
    expect(comp(r.model, 'C1')).toMatchObject({ operationIds: ['OP1', 'OP2', 'OP3', 'OP4'], responsibilities: [{ id: 'C1.R1' }, { id: 'C1.R2' }, { id: 'C1.R3' }, { id: 'C1.R4' }, { id: 'C3.R1' }, { id: 'C3.R2' }] });
    expect(r.changes.map((c) => [c.kind, c.subjectIds, c.reason])).toEqual([
      ['merge_component', ['C3', 'C1'], 'Merged the component "Tra cứu dữ liệu" into "Quản lý lịch hẹn", with its operations, responsibilities and dependencies.'],
      ['drop_relationship', ['REL1', 'C3'], '"Quản lý lịch hẹn" already depends on "Kiểm soát truy cập", so the dependency of "Tra cứu dữ liệu" on "Kiểm soát truy cập" for "kiểm tra quyền xem dữ liệu" was dropped.'],
      ['drop_relationship', ['REL3', 'C3'], 'The dependency of "Tra cứu dữ liệu" on "Quản lý lịch hẹn" for "đọc lịch hẹn để hiển thị" is now inside one component, so it was dropped.'],
    ]);
  });

  it('removes a component that holds no operation, and its responsibilities and dependencies with it', () => {
    const r = edit([{ op: 'remove_component', componentId: 'C2' }]);
    expect(r.ok).toBe(true);
    expect(r.model.components.map((c) => c.id)).toEqual(['C1', 'C3']);
    expect(r.model.relationships.map((x) => x.id)).toEqual(['REL3']);
    expect(r.changes.map((c) => [c.kind, ...c.subjectIds])).toEqual([
      ['remove_component', 'C2'], ['remove_responsibility', 'C2.R1', 'C2'], ['remove_responsibility', 'C2.R2', 'C2'], ['remove_responsibility', 'C2.R3', 'C2'], ['drop_relationship', 'REL1', 'C2'], ['drop_relationship', 'REL2', 'C2'],
    ]);
    // Emptied first, one that held operations goes too.
    expect(edit([{ op: 'move_operation', operationId: 'OP3', to: 'C1' }, { op: 'move_operation', operationId: 'OP4', to: 'C1' }, { op: 'remove_component', componentId: 'C3' }]).ok).toBe(true);
  });

  it('moves an operation that two components hold away from the others, so that only one holds it', () => {
    const shared = deepFreeze({ ...model, components: model.components.map((c) => (c.id === 'C1' ? { ...c, operationIds: [...c.operationIds, 'OP4'] } : c)) });
    for (const to of ['C1', 'C3', 'C2']) {
      const r = edit([{ op: 'move_operation', operationId: 'OP4', to }], {}, shared);
      expect(r.model.components.filter((c) => c.operationIds.includes('OP4')).map((c) => c.id), to).toEqual([to]);
      expect(comp(r.model, to).operationIds.filter((id) => id === 'OP4')).toHaveLength(1);
    }
    expect(edit([{ op: 'move_operation', operationId: 'OP4', to: 'C2' }], {}, shared).changes).toMatchObject([
      { subjectIds: ['OP4', 'C2', 'C1', 'C3'], reason: 'Moved the operation "Xem dữ liệu phòng khám" from "Quản lý lịch hẹn" and "Tra cứu dữ liệu" to "Kiểm soát truy cập".' },
    ]);
  });

  it('gives an operation nobody holds to a component', () => {
    const { model: out, changes } = edit([{ op: 'move_operation', operationId: 'OP5', to: 'C2' }], { operations: new Map([['OP5', 'Nhắc lịch']]) });
    expect(comp(out, 'C2').operationIds).toEqual(['OP5']);
    expect(changes).toMatchObject([{ subjectIds: ['OP5', 'C2'], reason: 'Moved the operation "Nhắc lịch" to "Kiểm soát truy cập".' }]);
  });

  it('says of a component only what changed', () => {
    const { name, purpose } = components[0]!;
    const said = (o: { name: string | null; purpose: string | null }) => edit([{ op: 'edit_component', componentId: 'C1', ...o }]).changes.map((c) => c.reason);
    expect(said({ name: 'Lịch hẹn', purpose })).toEqual(['Renamed the component "Quản lý lịch hẹn" to "Lịch hẹn".']);
    expect(said({ name, purpose: 'Giữ lịch.' })).toEqual(['Gave the component "Quản lý lịch hẹn" another purpose: "Giữ lịch."']);
  });

  it('gives out no id that an earlier revision or an earlier edit of the list has used', () => {
    const r = edit([
      NEW, addResp(), { op: 'remove_responsibility', responsibilityId: 'C2.R3' }, addResp({ componentId: 'C2' }), { op: 'drop_relationship', relationshipId: 'REL3' }, addRel(),
      { ...NEW, key: 'NEW2', name: 'Báo cáo' }, { op: 'remove_component', componentId: 'NEW2' }, { ...NEW, key: 'NEW3', name: 'Nhật ký', kind: 'external_system' },
    ], { retired: ['C4', 'C1.R5', 'REL4'] });
    expect(r.changes.filter((c) => c.kind.startsWith('add_')).map((c) => c.subjectIds[0])).toEqual(['C5', 'C1.R6', 'C2.R4', 'REL5', 'C6', 'C7']);
    // A responsibility that outlived its component still says that the number is taken.
    const moved = deepFreeze({ ...model, components: model.components.map((c) => (c.id === 'C1' ? { ...c, responsibilities: [...c.responsibilities, { ...c.responsibilities[0]!, id: 'C8.R1' }] } : c)) });
    expect(edit([NEW], {}, moved).changes[0]!.subjectIds).toEqual(['C9']);
  });

  it('changes none of its arguments', () => {
    expect(() => edit([NEW, { op: 'merge_component', componentId: 'C3', into: 'C1' }, { op: 'remove_component', componentId: 'C2' }])).not.toThrow();
  });
});

describe('applyEdits: every edit, refused', () => {
  it('names what is not there, at the field that names it', () => {
    expect(refused([
      { op: 'edit_component', componentId: 'C9', name: 'x', purpose: null }, { op: 'merge_component', componentId: 'C9', into: 'C1' }, { op: 'merge_component', componentId: 'C1', into: 'NEW1' }, { op: 'remove_component', componentId: 'C9' },
      { op: 'move_operation', operationId: 'OP9', to: 'C1' }, { op: 'move_operation', operationId: 'OP1', to: 'C9' }, { op: 'move_responsibility', responsibilityId: 'C9.R1', to: 'C1' }, { op: 'move_responsibility', responsibilityId: 'C1.R1', to: 'C9' },
      addResp({ componentId: 'C9' }), addResp({ sourceRequirementIds: ['R2', 'R9'] }), editResp('C9.R1', { text: 't' }), editResp('C1.R1', { sourceRequirementIds: ['R9'] }), { op: 'remove_responsibility', responsibilityId: 'C9.R1' },
      addRel({ from: 'C9' }), addRel({ to: 'C9' }), addRel({ sourceRequirementIds: ['R9'] }), editRel('REL9', { mode: 'sync' }), { op: 'drop_relationship', relationshipId: 'REL9' },
    ])).toEqual([
      '/edits/0/componentId', '/edits/1/componentId', '/edits/2/into', '/edits/3/componentId', '/edits/4/operationId', '/edits/5/to', '/edits/6/responsibilityId', '/edits/7/to',
      '/edits/8/componentId', '/edits/9/sourceRequirementIds', '/edits/10/responsibilityId', '/edits/11/sourceRequirementIds', '/edits/12/responsibilityId',
      '/edits/13/from', '/edits/14/to', '/edits/15/sourceRequirementIds', '/edits/16/relationshipId', '/edits/17/relationshipId',
    ].map((path) => [RULES.UNKNOWN_ID, path]));
  });

  it('says why the model cannot take it', () => {
    const cases: [ReviewerEdit, string, RegExp][] = [
      [{ op: 'move_operation', operationId: 'OP1', to: 'C1' }, '/edits/0/to', /already holds/],
      [{ op: 'move_responsibility', responsibilityId: 'C1.R1', to: 'C1' }, '/edits/0/to', /already holds/],
      [{ op: 'merge_component', componentId: 'C1', into: 'C1' }, '/edits/0/into', /into itself/],
      [{ op: 'remove_component', componentId: 'C3' }, '/edits/0/componentId', /"Tra cứu dữ liệu" still holds 2 operations \("Xem hồ sơ", "Xem dữ liệu phòng khám"\)/],
      [addRel({ to: 'C1' }), '/edits/0/to', /on itself/],
      [addRel({ from: 'C3', to: 'C2' }), '/edits/0/to', /already depends on/],
      [{ op: 'edit_component', componentId: 'C1', name: 'Quản lý lịch hẹn', purpose: null }, '/edits/0', /changes nothing/],
      [editResp('C1.R1', { basis: 'explicit' }), '/edits/0', /changes nothing/],
      [editRel('REL1', { mode: 'sync' }), '/edits/0', /changes nothing/],
    ];
    for (const [e, path, message] of cases) {
      const r = edit([e]);
      expect([r.ok, r.findings.map((f) => [f.ruleId, f.path])], JSON.stringify(e)).toEqual([false, [[RULES.EDIT_REFUSED, path]]]);
      expect(r.findings[0]!.message).toMatch(message);
      expect(Finding.safeParse(r.findings[0]).success).toBe(true);
    }
  });

  it('an external system does nothing of the system: it takes no operation, and merges only with another one', () => {
    const mixed = deepFreeze({ ...model, components: [...model.components, ...['C4', 'C5'].map((id) => ({ ...model.components[1]!, id, name: `Cổng ${id}`, kind: 'external_system' as const, responsibilities: [], operationIds: [] }))] });
    const of = (e: ReviewerEdit, from = mixed) => { const r = edit([e], {}, from); return r.ok ? 'applied' : [r.findings[0]!.ruleId, r.findings[0]!.path, r.findings[0]!.message]; };
    expect(of({ op: 'move_operation', operationId: 'OP1', to: 'C4' })).toEqual([RULES.EDIT_REFUSED, '/edits/0/to', '"Cổng C4" is an external system, and an operation is something this system does.']);
    const kinds = 'A component of the system and an external system cannot be merged.';
    expect([of({ op: 'merge_component', componentId: 'C1', into: 'C4' }), of({ op: 'merge_component', componentId: 'C4', into: 'C1' })]).toEqual(Array(2).fill([RULES.EDIT_REFUSED, '/edits/0/into', kinds]));
    expect(of({ op: 'merge_component', componentId: 'C4', into: 'C5' })).toBe('applied');
    // One added in the list is as external as one that was there.
    expect(refused([{ ...NEW, kind: 'external_system' }, { op: 'move_operation', operationId: 'OP1', to: 'NEW1' }])).toEqual([[RULES.EDIT_REFUSED, '/edits/1/to']]);
    // An operation that is on one can be taken off it, and what it does and who needs it can be said.
    const held = deepFreeze({ ...mixed, components: mixed.components.map((c) => (c.id === 'C4' ? { ...c, operationIds: ['OP9'] } : c)) });
    expect(edit([{ op: 'move_operation', operationId: 'OP9', to: 'C1' }], { operations: new Map([['OP9', 'Gửi tin']]) }, held).ok).toBe(true);
    expect(edit([addResp({ componentId: 'C4' }), addRel({ from: 'C1', to: 'C4' })], {}, mixed).ok).toBe(true);
  });

  it('refuses the whole list when one edit does not fit, with one finding for each that does not, and what it broke does not count twice', () => {
    // The second takes the responsibilities away before it finds the operations: it has to leave no trace for the third.
    expect(refused([addResp(), { op: 'remove_component', componentId: 'C3' }, { op: 'move_responsibility', responsibilityId: 'C3.R1', to: 'C1' }, { op: 'drop_relationship', relationshipId: 'REL9' }])).toEqual([
      [RULES.EDIT_REFUSED, '/edits/1/componentId'], [RULES.UNKNOWN_ID, '/edits/3/relationshipId'],
    ]);
  });

  it('sees the model as the edits before it left it', () => {
    expect(refused([{ op: 'merge_component', componentId: 'C3', into: 'C1' }, { op: 'move_operation', operationId: 'OP1', to: 'C3' }])).toEqual([[RULES.UNKNOWN_ID, '/edits/1/to']]);
    expect(refused([{ op: 'move_operation', operationId: 'OP1', to: 'NEW1' }, NEW])).toEqual([[RULES.UNKNOWN_ID, '/edits/0/to']]);
    expect(refused([NEW, { ...NEW, name: 'Khác' }])).toEqual([[RULES.DUPLICATE_KEY, '/edits/1/key']]);
  });

  it('refuses a list that leaves the model as it was, or without a component of the system', () => {
    expect(refused([NEW, { op: 'remove_component', componentId: 'NEW1' }])).toEqual([[RULES.EDIT_REFUSED, '/edits']]);
    const bare = deepFreeze({ ...model, components: model.components.map((c) => ({ ...c, operationIds: [], kind: c.id === 'C3' ? 'external_system' as const : c.kind })) });
    expect(refused([{ op: 'remove_component', componentId: 'C1' }, { op: 'remove_component', componentId: 'C2' }], {}, bare)).toEqual([[RULES.EDIT_REFUSED, '/edits']]);
  });
});

describe('applyEdits: labels', () => {
  const labels = (r: ReturnType<typeof edit>) => r.findings.map((f) => [f.ruleId, f.severity, f.path, f.recordId]);

  it('explicit needs a requirement: without one the record is inferred, and the reviewer is told', () => {
    const r = edit([addResp({ sourceRequirementIds: [] }), addRel({ sourceRequirementIds: [], basis: 'explicit' }), editResp('C1.R1', { sourceRequirementIds: [] }), editRel('REL3', { basis: 'explicit' })]);
    expect(r.ok).toBe(true);
    expect([resp(r.model, 'C1.R5')!.basis, resp(r.model, 'C1.R1')!.basis, ...r.model.relationships.slice(2).map((x) => x.basis)]).toEqual(['inferred', 'inferred', 'inferred', 'inferred']);
    expect(labels(r)).toEqual([
      [RULES.NO_SOURCE, 'warning', '/edits/0/sourceRequirementIds', 'C1.R5'], [RULES.NO_SOURCE, 'warning', '/edits/1/sourceRequirementIds', 'REL4'],
      [RULES.NO_SOURCE, 'warning', '/edits/2/sourceRequirementIds', 'C1.R1'], [RULES.NO_SOURCE, 'warning', '/edits/3/basis', 'REL3'],
    ]);
  });

  it('the reviewer confirms a record with its basis alone, or gives it back to nobody', () => {
    const unknown = deepFreeze({ ...model, components: model.components.map((c) => (c.id === 'C2' ? { ...c, responsibilities: c.responsibilities.map((x) => ({ ...x, basis: 'unknown' as const })) } : c)) });
    const r = edit([editResp('C2.R1', { basis: 'explicit' }), editResp('C2.R2', { basis: 'inferred' }), editResp('C1.R1', { basis: 'unknown' }), editRel('REL3', { basis: 'inferred' })], {}, unknown);
    expect(['C2.R1', 'C2.R2', 'C2.R3', 'C1.R1'].map((id) => resp(r.model, id)!.basis)).toEqual(['explicit', 'inferred', 'unknown', 'unknown']);
    expect(r.findings).toEqual([]);
  });

  it('explicit on a record that is inferred and cites nothing changes nothing, and says what is missing', () => {
    const bare = deepFreeze({ ...model, components: model.components.map((c) => (c.id === 'C2' ? { ...c, responsibilities: [{ ...c.responsibilities[2]!, sourceRequirementIds: [] }] } : c)) });
    const r = edit([editResp('C2.R3', { basis: 'explicit' })], {}, bare);
    expect(r.findings).toEqual([expect.objectContaining({ ruleId: RULES.EDIT_REFUSED, severity: 'blocking', path: '/edits/0/basis', message: expect.stringContaining('cites no requirement') })]);
  });

  it('tells of a component that ends up holding nothing, and of two that have one name', () => {
    const r = edit([NEW, { ...NEW, key: 'NEW2', name: ' thông  BÁO', kind: 'external_system' }, { op: 'move_operation', operationId: 'OP3', to: 'C1' }, { op: 'move_operation', operationId: 'OP4', to: 'C1' }, { op: 'move_responsibility', responsibilityId: 'C3.R1', to: 'C1' }, { op: 'move_responsibility', responsibilityId: 'C3.R2', to: 'C1' }]);
    expect(r.ok).toBe(true);
    // An external system may hold nothing.
    expect(labels(r)).toEqual([[RULES.EMPTY_COMPONENT, 'warning', '/model/components/2', 'C3'], [RULES.EMPTY_COMPONENT, 'warning', '/model/components/3', 'C4'], [RULES.SAME_NAME, 'warning', '/model/components/4/name', 'C5']]);
  });
});

describe('applyEdits: the mapping follows', () => {
  it('a moved responsibility and those of a merged component keep their mappings', () => {
    for (const edits of [[{ op: 'move_responsibility', responsibilityId: 'C1.R3', to: 'C2' }], [{ op: 'merge_component', componentId: 'C2', into: 'C1' }]] as ReviewerEdit[][]) {
      const r = edit(edits);
      expect(r.mappings).toEqual(mappings);
      expect(r).toMatchObject({ findings: [], reopened: [] });
    }
  });

  it('a target whose last responsibility was removed is not covered any more, and says what stated it; nor is the requirement of a criterion known to be', () => {
    const r = edit([{ op: 'remove_responsibility', responsibilityId: 'C1.R2' }]);
    // M3 is R1 AC2, carried by C1.R2 alone. M1 is R1 as a whole, carried by C1.R1.
    expect(target(r.mappings, 'M3')).toEqual({
      ...target(mappings, 'M3'), status: 'not_covered', primaryResponsibilityIds: [], componentIds: ['C1'],
      uncovered: 'The reviewer removed what stated it: "Trả phản hồi xung đột chỉ rõ slot khi slot đã có lịch được xác nhận."',
    });
    expect(target(r.mappings, 'M1')).toEqual({ ...target(mappings, 'M1'), status: 'unknown', uncovered: 'AC2 is no longer known to be covered.', judgedBeforeEdit: true });
    expect(r.reopened).toEqual(['M3', 'M1']);
    expect(r.findings).toEqual([
      { ruleId: RULES.LOST_CARRIER, severity: 'warning', path: '/mapping/mappings/2', recordId: 'M3', message: expect.stringContaining('R1 AC2') },
      { ruleId: RULES.LOST_CARRIER, severity: 'warning', path: '/mapping/mappings/0', recordId: 'M1', message: 'R1 was covered, but its AC2 is no longer known to be, so neither is R1.' },
    ]);
    expect(r.mappings.filter((m) => !r.reopened.includes(m.id))).toEqual(mappings.filter((m) => !r.reopened.includes(m.id)));
    for (const m of r.mappings) expect(MappingRecord.safeParse(m).success).toBe(true);
  });

  it('with a primary one gone nobody knows whether it is covered, whatever is left: another primary one, or only what it needs besides', () => {
    const r = edit([{ op: 'remove_responsibility', responsibilityId: 'C2.R1' }]);
    // M11 (R4 AC1): C2.R1 primary, C2.R3 supporting. M10 (R4): C2.R1 and C2.R2 primary. M12 (R4 AC2) does not rest on it.
    expect(target(r.mappings, 'M11')).toMatchObject({ status: 'unknown', primaryResponsibilityIds: [], supportingResponsibilityIds: ['C2.R3'], uncovered: expect.stringMatching(/^The reviewer removed what stated it: "/), judgedBeforeEdit: true });
    expect(target(r.mappings, 'M10')).toMatchObject({ status: 'unknown', primaryResponsibilityIds: ['C2.R2'], uncovered: 'The reviewer removed part of what stated it: "Chặn bệnh nhân xem hồ sơ không phải của mình."', judgedBeforeEdit: true });
    expect(target(r.mappings, 'M12')).toEqual(target(mappings, 'M12'));
    expect(r.reopened).toEqual(['M10', 'M11']);
    expect(r.findings.map((f) => [f.ruleId, f.severity, f.recordId])).toEqual([[RULES.LOST_CARRIER, 'warning', 'M10'], [RULES.LOST_CARRIER, 'warning', 'M11']]);
  });

  it('with only a supporting one gone it stays as it was judged, and that is said', () => {
    const r = edit([{ op: 'remove_responsibility', responsibilityId: 'C2.R3' }]);
    expect(r.mappings.filter((m) => m.judgedBeforeEdit).map((m) => [m.id, m.status, m.uncovered])).toEqual([['M10', 'covered', null], ['M11', 'covered', null], ['M12', 'covered', null]]);
    expect(r.reopened).toEqual([]);
    expect(r.findings.map((f) => [f.severity, f.recordId])).toEqual([['info', 'M10'], ['info', 'M11'], ['info', 'M12']]);
  });

  it('a carrier that no longer rests on the requirement leaves the judgement and marks it; one that still does marks nothing', () => {
    const marked = (r: ReturnType<typeof edit>) => r.mappings.filter((m) => m.judgedBeforeEdit).map((m) => [m.id, m.status]);
    expect(marked(edit([editResp('C2.R1', { sourceRequirementIds: ['R1'] })]))).toEqual([['M10', 'covered'], ['M11', 'covered']]);
    expect(marked(edit([editResp('C2.R1', { sourceRequirementIds: ['R4', 'R1'] })]))).toEqual([]);
  });

  it('what was open before keeps its words next to what the reviewer removed; a system-wide requirement stays one', () => {
    const r = edit([{ op: 'remove_responsibility', responsibilityId: 'C1.R3' }, { op: 'remove_responsibility', responsibilityId: 'C1.R4' }]);
    expect(target(r.mappings, 'M4')).toMatchObject({ status: 'not_covered', uncovered: expect.stringMatching(/^Chưa có responsibility nào nêu .* The reviewer removed what stated it: "Hủy lịch và ghi lại .*", "Giải phóng slot .*"$/) });
    // One of the two that carry R2, which is partial: it stays partial, and a decision of an earlier pass on it does not hold.
    const one = edit([{ op: 'remove_responsibility', responsibilityId: 'C1.R4' }]);
    expect(target(one.mappings, 'M4')).toMatchObject({ status: 'partial', primaryResponsibilityIds: ['C1.R3'], uncovered: expect.stringMatching(/^Chưa có responsibility nào nêu .* The reviewer removed part of what stated it: "Giải phóng slot .*"$/), judgedBeforeEdit: true });
    expect(one.reopened).toEqual(['M4', 'M6']);
    const wide = applyEdits([{ op: 'remove_responsibility', responsibilityId: 'C1.R1' }], model, deepFreeze(mappings.map((m) => (m.id === 'M7' ? { ...m, primaryResponsibilityIds: ['C1.R1'] } : m))), context);
    expect(target(wide.mappings, 'M7')).toEqual({ ...target(mappings, 'M7'), primaryResponsibilityIds: [] });
  });

  it('an open target the reviewer may have answered keeps its status and says that nobody judged it again; a covered one is left alone', () => {
    const before = (r: ReturnType<typeof edit>) => r.mappings.filter((m) => m.judgedBeforeEdit).map((m) => [m.id, m.status]);
    // M4 is R2, partial. The new responsibility cites R2; M5 and M6 are its criteria, covered.
    expect(before(edit([addResp()]))).toEqual([['M4', 'partial']]);
    expect(before(edit([editResp('C1.R3', { text: 'Hủy lịch, chỉ cho bệnh nhân.' })]))).toEqual([['M4', 'partial'], ['M5', 'covered']]);
    expect(before(edit([addResp({ sourceRequirementIds: ['R1'] }), editResp('C1.R3', { basis: 'inferred' })]))).toEqual([]);
  });
});
