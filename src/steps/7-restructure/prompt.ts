import type { AnsweredClarification, StepAnswers } from '../../contracts/clarification.js';
import type { Constraint, Requirement, SystemInput } from '../../contracts/input.js';
import type { ChangeRecord, IssueRecord, RestructuredModel, SettledIssue } from '../../contracts/restructure.js';
import type { WorkflowAnalysis } from '../../contracts/workflows.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, BOUNDARY_CRITERIA, COVERAGE_RULE, definitions, PIPELINE_CONTEXT } from '../../contracts/glossary.js';
import type { ChatMessage } from '../../llm/structured.js';
import { NEW_KEYS, targetKey } from './contract.js';

// Text only: no checks, no decisions.

const PATCH_SYSTEM = `You revise the first logical component model of a software system built from structured Solution Architect requirements. The model (components with their operations and responsibilities, and the dependencies between them) and the issues that the earlier analysis left open are listed in the user message with their ids. In this step you propose the smallest set of changes that answers the issues. Code applies your changes in a fixed order and checks every id.

${PIPELINE_CONTEXT}

${definitions('component', 'responsibility', 'dependency', 'basis')}

${BOUNDARY_CRITERIA}

Answer with these lists; any of them may be empty:
- \`newComponents\`: a component to add. Give it one of the keys ${NEW_KEYS.join(', ')}; the other lists of this answer refer to it by that key. A split is a new component plus the operations and responsibilities moved into it. A component left with no operation and no responsibility is removed by code, so merging two components means moving or merging everything out of one.
- \`moves\`: an operation or a responsibility that moves to another component, named by its id. A responsibility keeps its id.
- \`mergeResponsibilities\`: a responsibility that states the same obligation as another one, or part of it, in the same or another component. The two become one: \`responsibilityId\` is removed, and \`intoResponsibilityId\` stays and takes over its mappings. \`text\` is what the one that stays says from then on: one sentence that still states every obligation of both (who may act, what is refused, which limit applies, what is recorded) and adds nothing. When several merge into the same one, give each of them the same \`text\`, stating all of them.
- \`addResponsibilities\`: a missing responsibility: one short sentence, the requirements it rests on, and \`basis\` as defined above. Only an obligation that no listed responsibility of any component states yet: check them all first.
- \`updateRationales\`: a new boundary rationale for an existing component whose operations or responsibilities change.
- \`addRelationships\`: a missing dependency: \`from\` needs the capability that \`to\` provides. Add one only when an issue shows that a responsibility of \`from\` cannot be carried out without \`to\`. A condition on who may act does not by itself make one component depend on another; a rule that a component of its own holds (for example which data belongs to which owner) does, for each component whose responsibilities must apply it. At most one per ordered pair; never one that already exists. \`basis\` as defined above.
- \`dropRelationships\`: a listed dependency the model does not need: no responsibility of \`from\` needs what \`to\` provides, or another dependency already carries it.
- \`declined\`: an issue you do not act on, with the reason. When the issue needs a business fact that the input and the answers do not give (what happens when something fails, who may do something, which limit applies), the Solution Architect must supply it: write one question for the Solution Architect in \`question\` and change nothing for that issue. Otherwise leave \`question\` empty, for example for a proposal whose trade-offs outweigh its benefit.

Rules:
- Every change names in \`issueIds\` the issues it answers. Answer every issue with at least one change or one decline.
- Prefer the smallest change: add a missing responsibility before moving or splitting anything.
- When an issue says that responsibilities overlap or state one obligation more than once, merge them; moving one of them leaves the overlap in place.
- Never merge a responsibility whose basis is \`unknown\` with one whose basis is not: the first rests on an answer the Solution Architect has not confirmed. Decline the issue and leave both as they are.
- An issue marked \`proposal\` is a judgement of the characteristics step: stated quality needs differ enough to consider another boundary. Weigh its benefit against its trade-offs, then apply it or decline it for a reason about this model. That quality needs are judged in the characteristics step is not a reason.
- An issue marked \`cycle\` names components that depend on each other in a cycle and lists every dependency between them as \`from\` → \`to\`. Look at each listed dependency in turn: drop it when no responsibility of \`from\` needs what \`to\` provides, or move the responsibility or operation that makes one direction necessary to the component on the other side, if it belongs there, and drop the dependency this leaves without a need. When every listed dependency carries a need that a responsibility states, decline the issue and say in \`reason\` which need runs in each direction. Never drop a needed dependency only to break the cycle. A cycle with other members than one settled in an earlier pass is a new issue.
- Never answer a missing business fact with a responsibility that states it, guesses it, or says that the Solution Architect must decide it; ask the Solution Architect in \`declined\` instead.
- An issue that only asks who recognises or identifies the person acting is declined when no requirement and no answer of the Solution Architect describes sign-in, accounts or identities: give that as the reason, leave \`question\` empty, and do not answer it with a new component or responsibility.
- \`Settled in earlier passes\` lists issues that earlier passes declined or asked the Solution Architect about. An open issue that restates one of them gets the same decision: decline it again with the same reason, or ask the same question.
- \`Changed in earlier passes\` lists what earlier passes changed, and why. Do not undo it: an obligation an earlier pass added is still stated after yours, by its own responsibility or in the \`text\` of a merge. A dependency an earlier pass added is the exception: when an issue marked \`cycle\` lists it and no responsibility needs it, drop it like any other.
- Do not restate what the model already holds, and do not invent business facts, requirements, technologies or deployment.
- ${ASSUMED_ANSWERS_RULE.basis}
- In every text field, refer to components, operations and requirements by their names or in plain words, not by their ids.
- Write every text in the language the requirement texts are written in. Do not translate.

Answer with JSON only, following the given schema.`;

/**
 * How step 7 treats a comment of the reviewer (ADR 0023). Only a pass that has one is told: every other pass sends the prompt it
 * always sent, so its stored replies still replay. The last sentences name what the lists cannot say; one list or field more and
 * the provider refuses the schema (contract.ts PATCH_LISTS).
 */
const REVIEWER_RULES = `- An issue marked \`reviewer\` is an instruction of the Solution Architect, who has reviewed this model and decides on it. Carry it out: make every change it asks for, and no change it does not ask for. It comes before the component boundaries above, before the decisions under \`Settled in earlier passes\`, before the rule not to undo what is under \`Changed in earlier passes\`, and before the rule never to merge a responsibility whose basis is \`unknown\` with one whose basis is not: when it asks for such a merge, make it, and code keeps the merged one \`unknown\`. A fact it states counts as an answer of the Solution Architect, and holds where an earlier answer says otherwise.
- For an issue marked \`reviewer\`, two lists may also name a listed record: this says it anew, in place of what it said. Do so for every listed responsibility and dependency that the instruction, or a change you make for it, leaves wrong or incomplete, and leave none that contradicts the instruction. In \`addResponsibilities\`, \`componentId\` is then the id of the responsibility, and \`text\` states everything it states from then on, what still holds included. In \`addRelationships\`, \`from\` and \`to\` are then a pair that is linked already, and \`capability\` says everything \`from\` needs of \`to\` from then on, what still holds included. In both, \`requirementIds\` lists every requirement the new words rest on, and \`basis\` is judged on the new words. Leave such a dependency out of \`dropRelationships\`.
- Decline an issue marked \`reviewer\` only when it contradicts a requirement or an acceptance criterion; say which one, by its id, and what it states. Ask a question only when the instruction cannot be carried out without a business fact that the input, the answers and the instruction itself do not give. When no list can express a part of it (another name or purpose for a component, the mode of a dependency, removing a responsibility), decline that part and say in \`reason\` that it has to be edited by hand. Make the changes for the other parts all the same.`;

const patchSystem = (issues: readonly IssueRecord[]) =>
  (issues.some((i) => i.source === 'reviewer') ? PATCH_SYSTEM.replace('\nRules:\n', () => `\nRules:\n${REVIEWER_RULES}\n`) : PATCH_SYSTEM);

const REMAP_SYSTEM = `You check how well the revised logical component model of a software system represents its structured Solution Architect requirements. The components and their responsibilities are listed in the user message with their ids. Return exactly one record for each target in \`Targets to map now\` (a requirement as a whole, or one of its acceptance criteria).

${definitions('responsibility', 'systemWide')}

Rules:
- \`target\`: the key of the target, chosen from the given keys. A requirement is named by its id, an acceptance criterion by the key shown in brackets in front of it.
- \`primaryResponsibilityIds\`: the responsibilities that carry the obligation; \`supportingResponsibilityIds\`: others it also needs. Choose only from the given ids, never the same id in both.
- \`status\`: \`covered\` when the listed responsibilities state the whole obligation; \`partial\` when only part; \`not_covered\` when none; \`system_wide\` when the requirement is system-wide as defined above.
- ${COVERAGE_RULE}
- A responsibility that cites the requirement id is not by itself coverage: its text must actually state the obligation.
- \`uncovered\`: one sentence stating the part no responsibility represents. Required for \`partial\` and \`not_covered\`; null otherwise.
- Judge only on the input, the answers and the listed components; treat the Solution Architect's answers as part of the input. Do not invent business facts.
- ${ASSUMED_ANSWERS_RULE.plain}
- Write \`uncovered\` in the language the requirement texts are written in. Do not translate.

Answer with JSON only, following the given schema.`;

const NOT_PROVIDED = '(not provided)';
const NONE = '(none)';
const list = (items: readonly string[], empty = NONE) => (items.length === 0 ? empty : items.join('; '));

function optionalLines(fields: Record<string, string | null | undefined>, indent: string): string[] {
  return Object.entries(fields)
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => `${indent}${key}: ${value}`);
}

function requirementBlock(r: Requirement | Constraint): string {
  return [
    `[${r.id}]${r.title ? ` ${r.title}` : ''}`,
    `  text: ${r.text}`,
    `  priority: ${r.priority ?? NOT_PROVIDED}`,
    ...optionalLines({ group: r.group, ...(r.details ?? {}) }, '  '),
    r.acceptance_criteria.length === 0 ? `  acceptance criteria: ${NOT_PROVIDED}` : '  acceptance criteria:',
    ...r.acceptance_criteria.map((criterion, index) => `    [${targetKey(r.id, index)}] ${criterion}`),
  ].join('\n');
}

function section(title: string, body: string[]): string {
  return `## ${title}\n${body.length === 0 ? NONE : body.join('\n')}`;
}

function inputSections(input: SystemInput, answers: StepAnswers): string[] {
  const sections = [
    `# ${input.title}`,
    section('Context', [input.context]),
    section('Actors', input.actors.map((actor) => `- ${actor}`)),
    section('Functional requirements', input.functional_requirements.map(requirementBlock)),
    section('Non-functional requirements', input.non_functional_requirements.map(requirementBlock)),
    section('Constraints', input.constraints.map(requirementBlock)),
    section('Operating conditions', Object.entries(input.operating_conditions).map(([key, value]) => `- ${key}: ${value ?? NOT_PROVIDED}`)),
  ];
  const details = optionalLines(input.project_details ?? {}, '- ');
  if (details.length > 0) sections.push(section('Project details', details));
  if (answers.answered.length > 0) sections.push(section('Questions already answered by the Solution Architect', answerLines(answers.answered)));
  const assumed = answers.assumed ?? [];
  if (assumed.length > 0) sections.push(section(ASSUMED_ANSWERS_TITLE, answerLines(assumed)));
  return sections;
}

const answerLines = (answers: readonly AnsweredClarification[]) =>
  answers.map((a, index) => `${index + 1}. [${a.requirementIds.join(', ')}] Question: ${a.question}\n   Answer: ${a.answer}`);

function operationSection(analysis: WorkflowAnalysis): string {
  return section(
    'Operations',
    analysis.operations.map((op) => `[${op.id}] ${op.name} (actors: ${list(op.actors, NOT_PROVIDED)}; source requirements: ${list([...new Set(op.sources.map((s) => s.requirementId))], NOT_PROVIDED)})`),
  );
}

function componentSection(model: RestructuredModel, analysis: WorkflowAnalysis): string {
  const names = new Map(analysis.operations.map((o) => [o.id, o.name]));
  return section(
    'Components',
    model.components.map((c) =>
      [
        `[${c.id}] ${c.name}`,
        `  kind: ${c.kind}`,
        `  purpose: ${c.purpose}`,
        `  boundary rationale: ${c.boundaryRationale ?? NOT_PROVIDED}`,
        `  operations: ${list(c.operationIds.map((id) => (names.has(id) ? `${id} ${names.get(id)}` : id)))}`,
        '  responsibilities:',
        ...(c.responsibilities.length === 0
          ? [`    ${NONE}`]
          : c.responsibilities.flatMap((r) => [`    [${r.id}] ${r.text}`, `      source requirements: ${list(r.sourceRequirementIds)}; basis: ${r.basis}`])),
      ].join('\n'),
    ),
  );
}

function dependencySection(model: RestructuredModel): string {
  const name = (id: string) => model.components.find((c) => c.id === id)?.name ?? id;
  return section(
    'Dependencies',
    model.relationships.map((r) => `- [${r.id}] ${name(r.from)} (${r.from}) depends on ${name(r.to)} (${r.to}) for: ${r.capability} [${r.basis}; ${r.mode}]`),
  );
}

function languageSection(input: SystemInput, fields: string): string[] {
  const first = input.functional_requirements[0];
  if (!first) return [];
  return [section('Output language', [`Write every ${fields} in the same language as the requirement texts above (the first one is "${first.text}"). Do not translate.`])];
}

const messages = (system: string, sections: string[]): ChatMessage[] => [
  { role: 'system', content: system },
  { role: 'user', content: sections.join('\n\n') },
];

export function buildPatchMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  model: RestructuredModel,
  issues: readonly IssueRecord[],
  settled: readonly SettledIssue[] = [],
  earlier: readonly string[] = [],
): ChatMessage[] {
  return messages(patchSystem(issues), [
    ...inputSections(input, answers),
    operationSection(analysis),
    componentSection(model, analysis),
    dependencySection(model),
    section(
      'Settled in earlier passes',
      settled.map((s) => (s.decision === 'ask_ba' ? `- (asked the Solution Architect) ${s.issueText}\n  question: ${s.question}` : `- (declined) ${s.issueText}\n  reason: ${s.reason}`)),
    ),
    section('Changed in earlier passes', earlier.map((line) => `- ${line}`)),
    section('Open issues', issues.map((i) => `- [${i.id}] (${i.source}) ${i.text}`)),
    ...languageSection(input, 'name, purpose, rationale, responsibility, capability and reason'),
  ]);
}

/**
 * What a pass changed, a line per change in plain words, for the recheck of step 5 and the prompt of the pass after it: by
 * then an id may be gone. Declined and asked issues are not here (`settled` carries them).
 */
export function changeLines(changes: readonly ChangeRecord[], before: RestructuredModel, after: RestructuredModel, analysis: WorkflowAnalysis): string[] {
  const components = [...after.components, ...before.components];
  const name = (id: string | undefined) => components.find((c) => c.id === id)?.name ?? id;
  const said = (id: string) => components.flatMap((c) => c.responsibilities).find((r) => r.id === id)?.text ?? id;
  const dependency = (id: string) => {
    const r = [...after.relationships, ...before.relationships].find((x) => x.id === id);
    return r ? `the dependency of ${name(r.from)} on ${name(r.to)} for "${r.capability}"` : id;
  };
  return changes.flatMap((c) => {
    const [subject, other] = c.subjectIds as [string, string | undefined];
    const why = ` (why: ${c.reason})`;
    switch (c.kind) {
      case 'add_component': return [`added the component ${name(subject)}${why}`];
      case 'move_operation': return [`moved the operation ${analysis.operations.find((o) => o.id === subject)?.name ?? subject} to ${name(other)}${why}`];
      case 'move_responsibility': return [`moved to ${name(other)}: "${said(subject)}"${why}`];
      case 'merge_responsibility': return [c.reason];
      case 'add_responsibility': return [`added to ${name(other)}: "${said(subject)}"${why}`];
      case 'update_rationale': return [`gave ${name(subject)} a new boundary rationale${why}`];
      case 'remove_component': return [`removed the component ${name(subject)}, left empty`];
      case 'add_relationship': return [`added ${dependency(subject)}${why}`];
      case 'drop_relationship': return [`dropped ${dependency(subject)}${why}`];
      case 'edit_responsibility': {
        const [was, is] = [before, after].map((model) => model.components.flatMap((x) => x.responsibilities).find((r) => r.id === subject));
        return was && is ? [`reworded "${was.text}" of ${name(other)}: it now says "${is.text}"${why}`] : [];
      }
      case 'edit_relationship': {
        const [was, is] = [before, after].map((model) => model.relationships.find((r) => r.id === subject));
        return was && is ? [`reworded the dependency of ${name(was.from)} on ${name(was.to)} for "${was.capability}": it is now for "${is.capability}"${why}`] : [];
      }
      default: return [];
    }
  });
}

export function buildRemapMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  model: RestructuredModel,
  targets: readonly string[],
): ChatMessage[] {
  return messages(REMAP_SYSTEM, [
    ...inputSections(input, answers),
    componentSection(model, analysis),
    section('Targets to map now', targets.map((key) => `- ${key}`)),
    ...languageSection(input, '`uncovered` sentence'),
  ]);
}
