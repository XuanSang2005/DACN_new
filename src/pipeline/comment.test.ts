import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryRunStore } from '../store/memory-run-store.js';
import { runOf } from '../store/run-store.js';
import { readComment } from './comment.js';
import { buildRun } from './revise.fixtures.js';
import { afterSaying, type StoredRevision, storedRevision } from './revision-state.js';

// What a comment of the reviewer names, read against the revision it is on (ADR 0023): revision 1 of the run of revise.fixtures.ts.

let stored: StoredRevision;
beforeEach(async () => {
  const run = runOf(new MemoryRunStore(), 'clinic', 'r1');
  await buildRun(run);
  stored = await storedRevision(run, 1);
});
const read = (note: string, on = stored) => readComment({ id: 'SA1', base: 1, note }, on);
/** What is said beside the comment. */
const beside = (note: string, on = stored) => read(note, on).issue.text.slice(note.length);

describe('what a comment names', () => {
  const BLOCKS = '"Chặn bệnh nhân xem hồ sơ không phải của mình và chặn nhân viên xem dữ liệu của phòng khám khác."';
  it.each([
    ['a scenario that is covered', 'S5', 'S5, the scenario "Xem dữ liệu trong phạm vi quyền" (covered: Đi lại S5.)', ['S5']],
    ['one that is not', 'S6', 'S6, the scenario "Truy cập khác chủ sở hữu hoặc chéo phòng khám" (partial: Không nói báo cho ai.)', ['S6']],
    ['a concern, also one that was declined', 'CN2', 'CN2, the concern "too_narrow: Chỉ còn hai trách nhiệm."', ['CN2']],
    ['a mapping that is open', 'M4', 'M4, the mapping of R2 (partial: Chưa nói thời hạn hủy.)', ['M4']],
    ['one that is not', 'M11', `M11, the mapping of R4#1 (covered by ${BLOCKS})`, ['M11']],
    ['a requirement', 'R2', 'R2 (partial: Chưa nói thời hạn hủy.)', ['M4']],
    ['an acceptance criterion as the lists show it', 'R4 AC1', `R4 AC1, the acceptance criterion R4#1 (covered by ${BLOCKS})`, ['M11']],
    ['as the chips show it', 'R4·AC2', `R4 AC2, the acceptance criterion R4#2 (covered by ${BLOCKS})`, ['M12']],
    ['as the prompts write it', 'R3#1', 'R3 AC1, the acceptance criterion R3#1 (system wide)', ['M8']],
    ['a characteristic', 'CH2', 'CH2, the quality need "Thời gian phản hồi p95" (performance: Thời gian phản hồi phía server ở percentile 95 không quá 2 giây.)', []],
    ['a rule', 'BR1', expect.stringMatching(/^BR1, the rule "/), []],
    ['a data item', 'D2', 'D2, the data "Lịch hẹn"', []],
    ['a workflow', 'W1', 'W1, the workflow "Đặt lịch"', []],
    ['a question with an assumed answer', 'I1', 'I1, the question "Ai tạo slot khám?" (open, assumed: Nhân viên phòng khám.)', []],
    ['a question of step 7, with the record it was asked about', 'RQ1', 'RQ1, the question "Báo cho ai khi truy cập bị chặn?" (open)', ['S6']],
  ])('%s: said beside it, and judged again', (_what, name, words, names) => {
    const said = read(`${name}: chưa đúng.`);
    expect(said.issue).toMatchObject({ id: 'SA1', source: 'reviewer' });
    expect(said.issue.text).toMatch(/^[^\n]+\n {2}It names .+\.$/s);
    expect(said.issue.text.slice(`${name}: chưa đúng.\n  It names `.length, -1)).toEqual(words);
    expect(said.names).toEqual(names);
  });

  it('several, each once, in the order they are named', () => {
    expect(beside('RQ1 và S5, rồi lại S5: xem M4.')).toBe('\n  It names RQ1, the question "Báo cho ai khi truy cập bị chặn?" (open); S5, the scenario "Xem dữ liệu trong phạm vi quyền" (covered: Đi lại S5.); M4, the mapping of R2 (partial: Chưa nói thời hạn hủy.).');
    expect(read('RQ1 và S5: xem M4.').names).toEqual(['S6', 'S5', 'M4']);
  });

  it('nothing that is part of another id, and nothing the pass sees by its id', () => {
    for (const note of ['S60, xS6 và S6.1.', 'Tách C3: C3.R2 và OP4 sang nơi khác, bỏ REL1.', 'Không nêu gì.']) expect(read(note)).toMatchObject({ issue: { text: note }, names: [] });
  });

  it('a requirement that has the id of a component is not told from it, so nothing is said; one that has the id of a record is the one that is meant', () => {
    const withConstraint = (id: string) => ({ ...stored, input: { ...stored.input, constraints: stored.input.constraints.map((c) => ({ ...c, id })) } });
    expect(beside('C1 quá rộng.', withConstraint('C1'))).toBe('');
    for (const id of ['S5', 'M4', 'I1']) expect(read(`${id} quá rộng.`, withConstraint(id))).toMatchObject({ names: [], answers: [{ requirementIds: [] }], issue: { text: `${id} quá rộng.\n  It names ${id} (not mapped).` } });
  });
});

describe('what a comment says is an answer of the Solution Architect', () => {
  const NOTE = 'I1: không phải nhân viên,\n bác sĩ tự tạo slot khám.';
  const WORDS = 'I1: không phải nhân viên, bác sĩ tự tạo slot khám.';

  it('to the question it names, in the words of the comment', () => {
    expect(read(NOTE).answers).toEqual([{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: WORDS }]);
    expect(read('I1 và RQ1: quản trị viên.').answers).toEqual([
      { question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'I1 và RQ1: quản trị viên.' }, { question: 'Báo cho ai khi truy cập bị chặn?', requirementIds: ['R4'], answer: 'I1 và RQ1: quản trị viên.' },
    ]);
  });

  it('naming none, it is a remark on the revision; what it does name is said, but not how that stood, which the calls after it are asked', () => {
    const remark = (more = '') => `What did the Solution Architect say of revision 1 of the component model, which may have changed since?${more}`;
    expect(read('Tách C3.').answers).toEqual([{ question: remark(), requirementIds: [], answer: 'Tách C3.' }]);
    // It cites no requirement, also one it names, so that it answers no question about that one (answers.ts).
    expect(read('S5 còn thiếu, xem R4 AC1 của R4.').answers).toEqual([{ question: remark(' The answer names S5, the scenario "Xem dữ liệu trong phạm vi quyền"; R4 AC1, the acceptance criterion R4#1.'), requirementIds: [], answer: 'S5 còn thiếu, xem R4 AC1 của R4.' }]);
  });

  it('once said, the question is answered: its assumption is gone, nobody waits for it, and what was assumed for the others stays', () => {
    const [i1, rq1] = [afterSaying(stored, read(NOTE).answers), afterSaying(stored, read('RQ1: quản trị viên.').answers)];
    expect([i1.answers.answered.map((a) => a.answer), i1.answers.assumedAnswers, [...i1.answers.assumed]]).toEqual([[WORDS], [], []]);
    // RQ1 is about R4, I1 about R1. The answer to one says nothing of the other, whatever requirements they share.
    expect(rq1.answers.assumedAnswers).toEqual(stored.answers.assumedAnswers);
    const shared = afterSaying(stored, [{ question: 'Báo cho ai khi truy cập bị chặn?', requirementIds: ['R1', 'R4'], answer: 'x' }]);
    expect(shared.answers.assumedAnswers).toEqual(stored.answers.assumedAnswers);
    // S6 was left to the Solution Architect. The declined CN2 is not.
    expect([stored, i1, rq1].map((s) => s.decided.settled.map((d) => d.issueId))).toEqual([['S6', 'CN2'], ['S6', 'CN2'], ['CN2']]);
  });

  it('named again, a question that was answered is said to be, and gets the new answer beside the old one', () => {
    const answered = { ...afterSaying(stored, read(NOTE).answers), openQuestions: stored.openQuestions.filter((q) => q.id !== 'I1') };
    expect(beside('I1: cả nhân viên nữa.', answered)).toBe(`\n  It names I1, the question "Ai tạo slot khám?" (answered: ${WORDS}).`);
    expect(read('I1: cả nhân viên nữa.', answered).answers).toEqual([{ question: 'Ai tạo slot khám?', requirementIds: ['R1'], answer: 'I1: cả nhân viên nữa.' }]);
  });
});
