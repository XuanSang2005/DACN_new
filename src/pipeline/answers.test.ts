import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ClarificationRecord } from '../contracts/clarification.js';
import { possiblyAnswered, resolveAnswers } from './answers.js';

const issue = (id: string, o: Partial<ClarificationRecord> = {}): ClarificationRecord => ({
  id, kind: 'business_gap', requirementIds: ['R1'], summary: 's', affects: 'a', question: `Question ${id}?`,
  options: [`${id} first`, `${id} second`, `${id} third`], recommended: 1,
  neededBy: 'component_modelling', raisedBy: '1-clarify', status: 'open', answer: null, ...o,
});

describe('resolveAnswers', () => {
  it('assumes the recommended option of every question the Solution Architect did not answer, apart from the Solution Architect answers', () => {
    const { answered, assumedAnswers, assumed } = resolveAnswers([issue('I1'), issue('I2', { requirementIds: ['R2'], recommended: 0 })], []);
    expect([...assumed]).toEqual([['I1', 'I1 second'], ['I2', 'I2 first']]);
    expect(answered).toEqual([]);
    expect(assumedAnswers).toEqual([
      { question: 'Question I1?', requirementIds: ['R1'], answer: 'I1 second' },
      { question: 'Question I2?', requirementIds: ['R2'], answer: 'I2 first' },
    ]);
  });

  it("keeps the Solution Architect's answers alone in answered and assumes nothing for that question (same text up to case and spacing)", () => {
    const fromBa = [{ question: '  question   i1? ', requirementIds: ['R1'], answer: 'Mine' }];
    const { answered, assumedAnswers, assumed } = resolveAnswers([issue('I1'), issue('I2', { requirementIds: ['R2'] })], fromBa);
    expect([...assumed.keys()]).toEqual(['I2']);
    expect(answered).toEqual(fromBa);
    expect(assumedAnswers).toEqual([{ question: 'Question I2?', requirementIds: ['R2'], answer: 'I2 second' }]);
  });

  it('gives steps 2-7 no assumption for a question needed only later, but still records it as assumed', () => {
    const issues = [issue('I1', { neededBy: 'later' }), issue('I2', { requirementIds: ['R2'], neededBy: 'unknown' }), issue('I3', { requirementIds: ['R3'] })];
    const { answered, assumedAnswers, assumed } = resolveAnswers(issues, []);
    expect([...assumed]).toEqual([['I1', 'I1 second'], ['I2', 'I2 second'], ['I3', 'I3 second']]);
    expect(assumedAnswers.map((a) => a.question)).toEqual(['Question I2?', 'Question I3?']);
    expect(answered).toEqual([]);
  });

  it('assumes nothing without a recommendation, without options, or for an issue that asks nothing', () => {
    const issues = [
      issue('I1', { recommended: null }),
      issue('I2', { options: [], recommended: null }),
      issue('I3', { kind: 'design_alternative', question: null, options: [], recommended: null }),
      issue('I4', { recommended: 7 }),
    ];
    expect(resolveAnswers(issues, [])).toEqual({ answered: [], assumedAnswers: [], assumed: new Map(), unanswered: ['I1', 'I2', 'I4'].map((id) => ({ question: `Question ${id}?`, requirementIds: ['R1'] })) });
  });

  it('names the questions steps 2-7 get no answer to: needed only later, or with nothing to assume; not an answered or an assumed one', () => {
    const issues = [issue('I1', { neededBy: 'later' }), issue('I2', { requirementIds: ['R2'], recommended: null }), issue('I3', { requirementIds: ['R3'] }), issue('I4', { requirementIds: ['R4'], neededBy: 'later' })];
    const { unanswered } = resolveAnswers(issues, [{ question: 'Question I4?', requirementIds: ['R4'], answer: 'Mine' }]);
    expect(unanswered).toEqual([{ question: 'Question I1?', requirementIds: ['R1'] }, { question: 'Question I2?', requirementIds: ['R2'] }]);
  });

  it('assumes nothing for an issue stored before ADR 0003, which has neither options nor recommended', () => {
    const { options: _o, recommended: _r, ...old } = issue('I1');
    const issues = [old as unknown as ClarificationRecord, issue('I2', { requirementIds: ['R2'] })];
    expect([...resolveAnswers(issues, []).assumed]).toEqual([['I2', 'I2 second']]);
  });

  it('assumes nothing for the only open question on the requirements of an answer worded differently, when its requirements lie within them', () => {
    const fromBa = [{ question: 'Ai được phép hủy lịch hẹn?', requirementIds: ['R2'], answer: 'Chỉ bệnh nhân.' }];
    const { answered, assumed } = resolveAnswers([issue('I1', { requirementIds: ['R2'] }), issue('I2', { requirementIds: ['R3'] })], fromBa);
    expect([...assumed.keys()]).toEqual(['I2']);
    expect(answered.map((a) => a.answer)).toEqual(['Chỉ bệnh nhân.']);
  });

  it('still assumes for a question reaching past the requirements of an answer worded differently', () => {
    const fromBa = [{ question: 'Ai được phép hủy lịch hẹn?', requirementIds: ['R2'], answer: 'Chỉ bệnh nhân.' }];
    expect([...resolveAnswers([issue('I1', { requirementIds: ['R1', 'R2'] })], fromBa).assumed.keys()]).toEqual(['I1']);
  });

  it('still assumes for every question when several open questions share the requirements of an answer worded differently', () => {
    const fromBa = [{ question: 'Ai được phép hủy lịch hẹn?', requirementIds: ['R2'], answer: 'Chỉ bệnh nhân.' }];
    const issues = [issue('I1', { requirementIds: ['R2'] }), issue('I2', { requirementIds: ['R2'] }), issue('I3', { requirementIds: ['R3'] })];
    expect([...resolveAnswers(issues, fromBa).assumed.keys()]).toEqual(['I1', 'I2', 'I3']);
  });

  it('counts a question answered by its own text as no longer open when judging an answer worded differently', () => {
    const fromBa = [
      { question: 'Question I2?', requirementIds: ['R2'], answer: 'Mine' },
      { question: 'Ai được phép hủy lịch hẹn?', requirementIds: ['R2'], answer: 'Chỉ bệnh nhân.' },
    ];
    const issues = [issue('I1', { requirementIds: ['R2'] }), issue('I2', { requirementIds: ['R2'] })];
    expect([...resolveAnswers(issues, fromBa).assumed.keys()]).toEqual([]);
  });

  it('does not change what it was given', () => {
    const issues = Object.freeze([Object.freeze(issue('I1'))]);
    const fromBa = Object.freeze([Object.freeze({ question: 'Other?', requirementIds: ['R9'], answer: 'x' })]);
    expect(() => resolveAnswers(issues, fromBa)).not.toThrow();
  });
});

describe('possiblyAnswered', () => {
  it('lists an answer worded differently from every question under each open question sharing a requirement with it', () => {
    const fromBa = [
      { question: 'Ai được phép hủy lịch hẹn?', requirementIds: ['R2'], answer: 'Chỉ bệnh nhân.' },
      { question: 'question i3?', requirementIds: ['R3'], answer: 'Matched by text' },
    ];
    const issues = [issue('I1', { requirementIds: ['R2'] }), issue('I2', { requirementIds: ['R1', 'R2'] }), issue('I3', { requirementIds: ['R3'] }), issue('I4', { requirementIds: [] })];
    expect([...possiblyAnswered(issues, fromBa)]).toEqual([['I1', ['Chỉ bệnh nhân.']], ['I2', ['Chỉ bệnh nhân.']]]);
  });
});

describe('clinic: the prepared answer about R2 against a step 1 that words its questions differently', () => {
  // cases/clinic/answers.json was written against an earlier step 1. The questions below are those of
  // the live step 1 run of 2026-11-29 (out/live/1-clarify/2026-11-29T11-08-24-948Z/A-0): I3 asks who may
  // cancel in other words than the prepared answer, I4 asks when, I5 is about slots on R1 and R2.
  const fromBa = JSON.parse(readFileSync(new URL('../../cases/clinic/answers.json', import.meta.url), 'utf8')).answers;
  const step1 = [
    issue('I1', { requirementIds: ['R1'], question: 'Ai được phép đặt lịch và đặt cho những bệnh nhân nào?', recommended: 0 }),
    issue('I2', { requirementIds: ['R1'], question: 'Lịch hẹn được xác nhận như thế nào sau khi đặt?', recommended: 0 }),
    issue('I3', { requirementIds: ['R2'], question: 'Ai được phép hủy lịch và hủy những lịch nào?', recommended: 0 }),
    issue('I4', { requirementIds: ['R2'], question: 'Có giới hạn thời điểm nào cho việc hủy lịch không?', recommended: 0 }),
    issue('I5', { requirementIds: ['R1', 'R2'], question: 'Việc tạo và quản lý slot có thuộc phạm vi hệ thống này không?', recommended: 0 }),
    issue('I6', { requirementIds: ['R4'], question: 'Một nhân viên phòng khám có thể thuộc bao nhiêu phòng khám?', recommended: 0 }),
    issue('I7', { requirementIds: ['R3'], question: 'Mục tiêu p95 ≤ 2 giây áp dụng cho những thao tác nào?', recommended: 0, neededBy: 'later' }),
    issue('I9', { requirementIds: ['R1'], kind: 'design_alternative', question: null, options: [], recommended: null }),
  ];
  const cancel = 'Chỉ bệnh nhân được hủy lịch hẹn của chính mình; nhân viên phòng khám không được hủy lịch.';

  it('does not close any question on the answer, and marks the open questions on R2 as possibly answered by it', () => {
    expect([...possiblyAnswered(step1, fromBa)]).toEqual([['I3', [cancel]], ['I4', [cancel]], ['I5', [cancel]]]);
  });

  it('still assumes for the slot-scope and cancellation questions: three open questions share R2, so the answer is not taken to settle any one', () => {
    const { answered, assumed, assumedAnswers } = resolveAnswers(step1, fromBa);
    expect([...assumed.keys()]).toEqual(['I1', 'I2', 'I3', 'I4', 'I5', 'I6', 'I7']);
    expect(assumedAnswers.map((a) => a.question)).not.toContain(step1[6]!.question);
    expect(answered.map((a) => a.answer)).toEqual([cancel]);
  });

  it('assumes nothing for the cancellation question when it is the only open question on R2', () => {
    const narrower = step1.filter((i) => i.id !== 'I4' && i.id !== 'I5');
    expect(resolveAnswers(narrower, fromBa).assumed.has('I3')).toBe(false);
    expect(possiblyAnswered(narrower, fromBa).get('I3')).toEqual([cancel]);
  });
});
