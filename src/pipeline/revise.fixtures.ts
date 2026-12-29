import { readFileSync } from 'node:fs';
import type { ClarificationRecord } from '../contracts/clarification.js';
import { CharacteristicsOutput } from '../contracts/characteristics.js';
import { ComponentsOutput } from '../contracts/components.js';
import { SystemInput } from '../contracts/input.js';
import { InteractionsOutput } from '../contracts/interactions.js';
import { MappingOutput } from '../contracts/mapping.js';
import { WorkflowAnalysis } from '../contracts/workflows.js';
import { writeArtefact } from '../core/artefacts.js';
import type { StructuredCall, StructuredResult } from '../llm/structured.js';
import { analyseInteractions } from '../steps/5-interactions/step.js';
import { analyseCharacteristics } from '../steps/6-characteristics/step.js';
import { restructure } from '../steps/7-restructure/step.js';
import type { renderModel } from '../steps/8-render/step.js';
import type { RunHandle } from '../store/run-store.js';
import { Scratch } from '../store/scratch.js';
import { resolveAnswers } from './answers.js';
import { drawRevision } from './draw.js';
import { rowOf } from './progress.js';
import { refine, type RefineSteps } from './refine.js';
import { loopOutcome } from './run.js';

// A finished clinic run for the tests of the reviewer's revisions: the real loop on a scripted LLM from the gold fixtures, stored
// as run-case stores it, so what is read back is what the loop really left. No LLM, no PlantUML.

const read = (path: string): any => JSON.parse(readFileSync(new URL(`../../cases/clinic/${path}`, import.meta.url), 'utf8'));
export const input = SystemInput.parse(read('input.json'));
export const analysis = WorkflowAnalysis.parse(read('gold/2-workflows.json').analysis);
export const { components } = ComponentsOutput.parse(read('gold/3-components.json').output);
export const mapping = MappingOutput.parse(read('gold/4-mapping.json').output);
export const interactions = InteractionsOutput.parse(read('gold/5-interactions.json').output);
/** The performance need of the gold, called architectural, so that stage 4.6 has one a source rates. */
export const characteristics = ((c: CharacteristicsOutput) => ({ ...c, characteristics: c.characteristics.map((x) => (x.quality === 'performance' ? { ...x, architectural: true } : x)) }))(CharacteristicsOutput.parse(read('gold/6-characteristics.json').output));

export type Answer = Record<string, unknown> | 'fail' | ((call: StructuredCall) => Record<string, unknown> | 'fail' | Promise<never>);
const USAGE = { promptTokens: 10, completionTokens: 5, totalTokens: 15, reasoningTokens: null, cachedTokens: null };

/** The LLM steps on a scripted LLM: `script[call]` holds the answers to the calls of that name, in order. Each call leaves its reply as the wrapper does. */
export function scripted(script: Record<string, Answer[]>): { steps: Partial<RefineSteps>; asked: { name: string; user: string; system: string }[] } {
  const asked: { name: string; user: string; system: string }[] = [];
  const callStructured = async (call: StructuredCall): Promise<StructuredResult> => {
    const answer = script[call.name]?.[asked.filter((a) => a.name === call.name).length];
    asked.push({ name: call.name, system: call.messages[0]!.content, user: call.messages[1]!.content });
    if (answer === undefined) throw new Error(`No answer to call ${asked.length}: ${asked.map((a) => a.name).join(', ')}`);
    const reply = typeof answer === 'function' ? await answer(call) : answer;
    writeArtefact(call.artefactDir, 'raw.json', { status: 200, body: JSON.stringify(reply) });
    const meta = { usage: USAGE, latencyMs: 1, attempts: 1, cached: false };
    return reply === 'fail' ? { ok: false, findings: [{ ruleId: 'LLM-HTTP-ERROR', severity: 'blocking', path: '', message: 'LLM provider returned HTTP 529: overloaded.' }], ...meta } : { ok: true, data: reply, findings: [], ...meta };
  };
  return {
    asked,
    steps: {
      analyseInteractions: (i, a, c, m, options) => analyseInteractions(i, a, c, m, options, { callStructured }),
      analyseCharacteristics: (i, a, c, int, options) => analyseCharacteristics(i, a, c, int, options, { callStructured }),
      restructure: (i, a, model, m, int, ch, options) => restructure(i, a, model, m, int, ch, options, { callStructured }),
    },
  };
}

/** Step 8 without PlantUML: the drawing says which revision it is of. */
export const render: typeof renderModel = async (_model, { revision }) => ({
  ok: true, puml: `@startuml\n' rev ${revision}\n@enduml`, svg: `<svg id="rev-${revision}"/>`, displayed: { componentIds: [], relationshipIds: [], foldedRelationshipIds: [] }, findings: [],
});

export const QUESTION: ClarificationRecord = {
  id: 'I1', kind: 'business_gap', requirementIds: ['R1'], summary: 's', affects: 'a', question: 'Ai tạo slot khám?', options: ['Nhân viên phòng khám.', 'Bác sĩ.', 'Hệ thống.'], recommended: 0,
  neededBy: 'component_modelling', raisedBy: '1-clarify', status: 'open', answer: null,
};
const issueIds = ['CN1', 'S3', 'S4'];
export const walk = (scenarioId: string, o: Record<string, unknown> = {}) => ({ scenarioId, componentIds: ['C1', 'C2'], walkthrough: `Đi lại ${scenarioId}.`, status: 'covered', uncovered: null, assumptions: [], ...o });

/**
 * What the loop did: pass 0 adds C1.R5, merges C2.R2 into C2.R1 and drops REL3, which makes revision 1; there S6 is open and
 * CN2 is new; pass 1 asks about S6 and declines CN2, and leaves M4 open. So the loop ended on revision 1 with a pass on it that changed nothing.
 */
const LOOP: Record<string, Answer[]> = {
  relationships: [{ relationships: interactions.relationships.map((r) => ({ from: r.from, to: r.to, capability: r.capability, operationIds: r.operationIds, requirementIds: r.sourceRequirementIds, basis: r.basis, mode: r.mode, rationale: r.rationale })) }],
  scenarios: [
    { scenarios: interactions.scenarios.map((s) => ({ name: s.name, workflowId: s.workflowId, kind: s.kind, sources: s.sources.map((x) => (x.criterionIndex === null ? x.requirementId : `${x.requirementId}#${x.criterionIndex + 1}`)), componentIds: s.componentIds, walkthrough: s.walkthrough, status: s.status, uncovered: s.uncovered, assumptions: s.assumptions })) },
    { scenarios: [walk('S3'), walk('S4'), walk('S5', { componentIds: ['C3', 'C2'] }), walk('S6', { componentIds: ['C3', 'C2'], status: 'partial', uncovered: 'Không nói báo cho ai.' })] },
  ],
  concerns: [
    { concerns: interactions.concerns.map((c) => ({ kind: c.kind, componentIds: c.componentIds, responsibilityIds: c.responsibilityIds, requirementIds: c.sourceRequirementIds, description: c.description })) },
    { concerns: [{ concernId: 'none', kind: 'too_narrow', componentIds: ['C2'], responsibilityIds: ['C2.R3'], requirementIds: ['R4'], description: 'Chỉ còn hai trách nhiệm.' }] },
  ],
  characteristics: [{ characteristics: characteristics.characteristics.map((c) => ({ quality: c.quality, name: c.name, requirementIds: c.sourceRequirementIds, operationIds: c.operationIds, goal: c.goal, conditions: c.conditions, architectural: c.architectural, effect: c.effect, verification: c.verification, question: c.question })) }],
  proposals: [{ proposals: [] }],
  patch: [
    {
      addResponsibilities: [{ componentId: 'C1', text: 'Chỉ cho bệnh nhân hủy lịch của chính mình.', requirementIds: ['R2'], basis: 'explicit', reason: 'Solution Architect trả lời.', issueIds }],
      mergeResponsibilities: [{ responsibilityId: 'C2.R2', intoResponsibilityId: 'C2.R1', text: 'Chặn bệnh nhân xem hồ sơ không phải của mình và chặn nhân viên xem dữ liệu của phòng khám khác.', issueIds }],
      dropRelationships: [{ relationshipId: 'REL3', reason: 'Không ai cần.', issueIds }],
    },
    { declined: [{ issueId: 'S6', reason: 'Input không nói.', question: 'Báo cho ai khi truy cập bị chặn?' }, { issueId: 'CN2', reason: 'Vẫn là một quy tắc chung.', question: '' }] },
  ],
  remap: [{ mappings: [{ target: 'R2', status: 'partial', primaryResponsibilityIds: ['C1.R3', 'C1.R5'], supportingResponsibilityIds: [], uncovered: 'Chưa nói thời hạn hủy.' }] }],
};

export const ROWS = [{ step: '1-clarify', ok: true, summary: '1 issues, 1 questions', calls: 1, findings: '-', prompt: 1, completion: 1, reasoning: null, ms: 1 }];
export const SUMMARY = { case: 'clinic', phase: 'build', status: 'done', pid: 7, startedAt: '2026-12-28T10:00:00.000Z', finishedAt: '2026-12-28T10:13:00.000Z', useCache: true, reasoningEffort: 'low' };

/** The same loop, but pass 0 also makes C2 depend on C1, which depends on it, and pass 1 declines that cycle. */
export const WITH_CYCLE: Record<string, Answer[]> = {
  ...LOOP,
  modes: [{ modes: [{ relationshipId: 'REL4', mode: 'sync' }] }],
  patch: [
    { ...(LOOP.patch![0] as object), addRelationships: [{ from: 'C2', to: 'C1', capability: 'chủ của lịch hẹn', requirementIds: ['R4'], basis: 'inferred', rationale: 'r', issueIds }] },
    { declined: [...(LOOP.patch![1] as { declined: object[] }).declined, { issueId: 'CY1', reason: 'Hai bên đều cần nhau.', question: '' }] },
  ],
};

/** Stores the run: revision 1, drawn, with M4 open. */
export async function buildRun(run: RunHandle, script = LOOP): Promise<void> {
  const scratch = new Scratch(run);
  try {
    const { answered, assumedAnswers, assumed, unanswered } = resolveAnswers([QUESTION], []);
    writeArtefact(scratch.dir('0-input'), 'output.json', input);
    writeArtefact(scratch.dir('1-clarify'), 'output.json', { issues: [QUESTION], attempts: 1 });
    writeArtefact(scratch.dir('2-workflows'), 'input.json', { input, answered, assumed: assumedAnswers });
    writeArtefact(scratch.dir('2-workflows'), 'output.json', { ...analysis, calls: 3 });
    writeArtefact(scratch.dir('3-components'), 'output.json', { components, calls: 2 });
    writeArtefact(scratch.dir('4-mapping'), 'output.json', { ...mapping, calls: 1 });
    const loop = await refine(input, analysis, components, mapping, { answered, assumed: assumedAnswers, unanswered, runDir: scratch.root }, scripted(script).steps);
    const { outcome } = await drawRevision({ input, issues: [QUESTION], fromBa: [], assumed, model: loop.model, stopped: loop.stopped, openIssueIds: loop.openIssueIds, questions: loop.questions, characteristics: loop.characteristics }, scratch, render);
    await scratch.flush();
    await run.writeSummary({ ...SUMMARY, loop: { stopped: loop.stopped, revision: loop.model.revision, openIssueIds: loop.openIssueIds }, rows: [...ROWS, ...loop.runs.map((r) => rowOf(loopOutcome(r))), rowOf(outcome)] });
  } finally {
    scratch.dispose();
  }
}
