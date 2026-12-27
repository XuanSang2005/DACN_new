import type { AnsweredClarification, StepAnswers } from '../../contracts/clarification.js';
import type { ComponentsOutput } from '../../contracts/components.js';
import type { Constraint, Requirement, SystemInput } from '../../contracts/input.js';
import type { ConcernRecord, InteractionRecord, ScenarioRecord } from '../../contracts/interactions.js';
import type { MappingOutput } from '../../contracts/mapping.js';
import type { SettledIssue } from '../../contracts/restructure.js';
import type { OperationRecord, WorkflowAnalysis } from '../../contracts/workflows.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, BOUNDARY_CRITERIA, definitions, PIPELINE_CONTEXT } from '../../contracts/glossary.js';
import type { ChatMessage } from '../../llm/structured.js';
import { sourceKey } from './contract.js';

// Text only: no checks, no decisions.

const CONTEXT = `You analyse the first logical component model of a software system built from structured Solution Architect requirements. The components, with their responsibilities and the business operations grouped into each, are already proposed and listed in the user message with their ids, together with the operations, workflows, data and business rules they rest on.

${PIPELINE_CONTEXT}`;

const JUDGE_RULE = `- Judge only on the input, the answers and the listed model; treat the Solution Architect's answers as part of the input. Do not invent business facts, components, responsibilities or technologies.`;

const COMMON_RULES = `${JUDGE_RULE}
- In every text field, refer to components, responsibilities, operations, workflows and requirements by their names or in plain words. Do not write their ids in these texts; ids belong only in the id fields.`;

/** The same in both calls that judge a mode. */
const MODE_RULE = `- \`mode\`: as defined above. Do not choose \`sync\` or \`async\` by habit or from what such systems usually do: only from what the input shows.`;

const RELATIONSHIPS_SYSTEM = `${CONTEXT} In this step you state the dependencies between the components. You do not change the components or their responsibilities.

${definitions('dependency', 'basis', 'mode')}

Rules:
- Record a dependency only when a responsibility of \`from\` cannot be carried out without \`to\`.
- A component of kind \`external_system\` may be either end, when the input says data is exchanged with that party.
- At most one relationship for each ordered pair of components: put every capability \`from\` needs from \`to\` into that one record.
- \`capability\`: a short phrase naming what \`to\` provides to \`from\`. Describe the capability, not a protocol, an interface technology or a message format.
- \`operationIds\`: the operations the dependency serves, chosen from the given ids.
- \`requirementIds\`: the requirements the dependency rests on, chosen from the given ids.
- \`basis\`: as defined above. Leave \`requirementIds\` empty only for \`inferred\` or \`unknown\`.
${MODE_RULE}
- \`rationale\`: one or two sentences saying why \`from\` needs \`to\`; for \`unknown\`, what the input leaves open. It may also say what shows the mode.
- ${ASSUMED_ANSWERS_RULE.basis}
${COMMON_RULES}
- An empty list is a valid answer when no component depends on another.
- Write \`capability\` and \`rationale\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

const MODES_SYSTEM = `${CONTEXT} The dependencies between the components are listed too. The last revision of the model added some of them without saying whether \`from\` waits for \`to\`. In this step you judge only that, for each dependency under \`Dependencies to judge\`. You do not change the model.

${definitions('dependency', 'mode')}

Rules:
- In "A depends on B", \`from\` is A and \`to\` is B.
- Return exactly one record for each dependency under \`Dependencies to judge\`.
- \`relationshipId\`: the id of the dependency, chosen from the given ids.
${MODE_RULE}
- The modes under \`Other dependencies of the model\` are already judged. Use them as reference: a dependency of the same kind gets the same mode, unless the definition or the input calls for another one.
- ${ASSUMED_ANSWERS_RULE.plain}
${JUDGE_RULE}

Answer with JSON only, following the given schema.`;

/** What a walk states, the same in both calls that walk through scenarios. */
const WALK_RULES = `- \`componentIds\`: the components that take part, in the order they act, chosen from the given ids.
- \`walkthrough\`: a few sentences stating which component does what, and through which dependency it relies on another.
- \`status\`: \`covered\` when the listed responsibilities and dependencies handle the whole scenario; \`partial\` when they handle only part of it; \`not_covered\` when no responsibility handles it. A responsibility that cites the requirement is not by itself coverage: its text must actually handle the step.
- \`uncovered\`: one sentence stating what no responsibility or dependency handles. Required for \`partial\` and \`not_covered\`; null for \`covered\`.
- \`assumptions\`: each fact the walkthrough had to assume that the input and the Solution Architect's answers do not state, one sentence each; empty when there is none. They are recorded for review, not as requirements.
- How the system recognises who is acting is not a gap unless a requirement or an answer of the Solution Architect describes sign-in, accounts or identities, not just who may act; note it in \`assumptions\` when the walkthrough relies on it. Refusing someone still needs a responsibility that states who may perform the action, and any data this takes beyond who is acting (for example which data belongs to which owner).`;

const SCENARIOS_SYSTEM = `${CONTEXT} The dependencies between the components are listed too. In this step you walk through representative scenarios to check whether the responsibilities and the dependencies handle them. You do not change the model.

Rules:
- For each workflow, walk through its normal flow, and each exception that the workflow lists or that a requirement, an acceptance criterion, a business rule or an answer of the Solution Architect implies. Add a scenario for a requirement, criterion or rule that no workflow covers.
- Do not write a scenario for a requirement that constrains the system as a whole (a quality target such as response time, a load condition, or a constraint on where or how the system runs). Those are analysed in a later step, not walked through here.
- \`workflowId\`: the workflow walked through, chosen from the given ids; \`none\` for a scenario that comes from a requirement or a rule alone.
- \`kind\`: \`normal\` for the expected flow, \`exception\` for a condition that is not met, a conflict or a refused action.
- \`name\`: a short phrase naming the situation.
- \`sources\`: the keys of the requirements and acceptance criteria the scenario comes from, chosen from the given keys. A requirement is named by its id, an acceptance criterion by the key shown in brackets in front of it.
${WALK_RULES}
- When the user message lists \`Settled in earlier passes\`, those gaps were already declined or asked of the Solution Architect. Do not add a scenario only to show one of them again.
- ${ASSUMED_ANSWERS_RULE.plain}
${COMMON_RULES}
- Write \`name\`, \`walkthrough\`, \`uncovered\` and \`assumptions\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

/** What a concern is, the same in both calls that state them. */
const CONCERN_KINDS = `${definitions('responsibility')}

${BOUNDARY_CRITERIA}

Each concern has exactly one kind:
- missing_responsibility: an obligation stated by a requirement, an acceptance criterion, a business rule or an answer of the Solution Architect that no responsibility states, such as who may perform an operation. How the system recognises who is acting is not one, even when a scenario assumes it, unless a requirement or such an answer describes sign-in, accounts or identities, not just who may act.
- overlapping_responsibility: two or more responsibilities, usually of different components, state the same obligation. The same condition on who may act, stated by several components each for its own operations, is not an overlap unless it rests on more than who is acting (for example on which data belongs to which owner). Neither is a stated obligation next to a detail of it that only an assumed answer gives (\`basis\` \`unknown\`): the two stay apart until the Solution Architect confirms the detail.
- too_broad: a component is too broad as stated in the component boundaries above.
- too_narrow: a component, or a pair of components, is too narrow as stated in the component boundaries above.
- missing_interaction: a scenario needs two components to coordinate but no dependency links them.`;

/** The same in both calls that state concerns. */
const CONCERN_RULES = `- Raise a concern only when the input, the answers, the scenarios or the mapping support it, and say in \`description\` what supports it.
- \`componentIds\`, \`responsibilityIds\`, \`requirementIds\`: the components, responsibilities and requirements concerned, chosen from the given ids.
- \`description\`: one or two sentences stating the problem. State the problem; do not design the new component model.
- Do not raise a concern about technologies, deployment or runtime sizing.
- When the user message lists \`Settled in earlier passes\`, do not raise a new concern that restates one of them: an earlier pass already declined it or asked the Solution Architect about it.
- ${ASSUMED_ANSWERS_RULE.plain}
${COMMON_RULES}`;

const CONCERNS_SYSTEM = `${CONTEXT} The dependencies between the components, the walkthrough of representative scenarios and the obligations the requirement mapping left uncovered are listed too. In this step you review the responsibilities and the boundaries of the components. You do not change the model; a later step acts on your concerns.

${CONCERN_KINDS}

Rules:
${CONCERN_RULES}
- An empty list is a valid answer when there is nothing to raise.
- Write \`description\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

// A recheck (ADR 0018): the last pass of step 7 changed the model, and only what it touched is judged again.

const CHANGED = 'What the last pass changed';
const TO_WALK = 'Scenarios to walk again';
const TO_CHECK = 'Concerns to check again';

const RECHECKED_SCENARIOS_SYSTEM = `${CONTEXT} The dependencies between the components are listed too. Representative scenarios were walked through before the last pass, which then made the changes under \`${CHANGED}\`. In this step you walk again through the scenarios under \`${TO_WALK}\`, and only those, to check whether the responsibilities and the dependencies handle them now. You do not change the model.

Rules:
- Return exactly one record for each scenario under \`${TO_WALK}\`. Do not add a scenario.
- \`scenarioId\`: the id of the scenario, chosen from the given ids. Its name, workflow, kind and sources stay as given: judge that situation, not another exception of the same workflow.
${WALK_RULES}
- ${ASSUMED_ANSWERS_RULE.plain}
${COMMON_RULES}
- Write \`walkthrough\`, \`uncovered\` and \`assumptions\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

const RECHECKED_CONCERNS_SYSTEM = `${CONTEXT} The dependencies between the components, the walkthrough of representative scenarios and the obligations the requirement mapping left uncovered are listed too. The responsibilities and the boundaries of the components were reviewed before the last pass, which then made the changes under \`${CHANGED}\`, some of them to answer the concerns under \`${TO_CHECK}\`. In this step you say which of those concerns still hold, and whether one of the changes caused a new one. You do not change the model; a later step acts on your concerns.

${CONCERN_KINDS}

Rules:
- \`concernId\`: the id of a concern under \`${TO_CHECK}\`, or \`none\` for a new concern.
- Return each concern under \`${TO_CHECK}\` that still holds, once, as it holds now. Leave out one that the changes resolved.
- Raise a new concern only when a change under \`${CHANGED}\` caused it, for example a new responsibility that repeats an existing one or that needs a dependency nobody added, and name that change in \`description\`. What the model already had before those changes was already reviewed: do not raise it.
${CONCERN_RULES}
- An empty list is a valid answer when none of the given concerns still holds and no change caused a new one.
- Write \`description\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

const NOT_PROVIDED = '(not provided)';
const NONE = '(none)';
const list = (items: readonly string[], empty = NOT_PROVIDED) => (items.length === 0 ? empty : items.join('; '));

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
    ...r.acceptance_criteria.map((criterion, index) => `    [${sourceKey(r.id, index)}] ${criterion}`),
  ].join('\n');
}

function section(title: string, body: string[]): string {
  return `## ${title}\n${body.length === 0 ? NONE : body.join('\n')}`;
}

/** The whole input and the answers, as Markdown sections. */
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

/** Operations, workflows, data and rules of the step 2 analysis; ids missing from a catalog are shown as the id itself. */
function analysisSections(analysis: WorkflowAnalysis): string[] {
  const dataName = (id: string) => analysis.data.find((d) => d.id === id)?.name ?? id;
  const ruleText = (id: string) => analysis.rules.find((r) => r.id === id)?.text ?? id;
  const operationBlock = (op: OperationRecord) =>
    [
      `[${op.id}] ${op.name}`,
      `  actors: ${list(op.actors)}`,
      `  source requirements: ${list([...new Set(op.sources.map((s) => s.requirementId))])}`,
      `  reads: ${list(op.reads.map(dataName))}`,
      `  writes: ${list(op.writes.map(dataName))}`,
      '  rules:',
      ...(op.ruleIds.length === 0 ? [`    ${NONE}`] : op.ruleIds.map((id) => `    - ${ruleText(id)}`)),
    ].join('\n');
  const indented = (title: string, items: readonly string[]) => [`  ${title}:`, ...(items.length === 0 ? [`    ${NONE}`] : items.map((s) => `    - ${s}`))];
  return [
    section('Operations', analysis.operations.map(operationBlock)),
    section(
      'Workflows',
      analysis.workflows.map((w) =>
        [`[${w.id}] ${w.name}`, `  operations: ${list(w.operationIds, NONE)}`, ...indented('steps', w.steps), ...indented('conditions', w.conditions), ...indented('exceptions', w.exceptions)].join('\n'),
      ),
    ),
  ];
}

function componentSection(components: ComponentsOutput, analysis: WorkflowAnalysis): string {
  const names = new Map(analysis.operations.map((o) => [o.id, o.name]));
  return section(
    'Components',
    components.components.map((c) =>
      [
        `[${c.id}] ${c.name}`,
        `  kind: ${c.kind}`,
        `  purpose: ${c.purpose}`,
        `  boundary rationale: ${c.boundaryRationale ?? NOT_PROVIDED}`,
        `  operations: ${list(c.operationIds.map((id) => (names.has(id) ? `${id} ${names.get(id)}` : id)), NONE)}`,
        '  responsibilities:',
        ...(c.responsibilities.length === 0
          ? [`    ${NONE}`]
          : c.responsibilities.flatMap((r) => [`    [${r.id}] ${r.text}`, `      source requirements: ${list(r.sourceRequirementIds, NONE)}`, `      basis: ${r.basis}`])),
      ].join('\n'),
    ),
  );
}

/** `toJudge` shows only what step 7 states: the empty operations and the 'unknown' mode it leaves would suggest an answer. */
function relationshipSection(relationships: readonly InteractionRecord[], components: ComponentsOutput, title = 'Dependencies', toJudge = false): string {
  const name = (id: string) => components.components.find((c) => c.id === id)?.name ?? id;
  return section(
    title,
    relationships.map((r) =>
      [
        `[${r.id}] ${name(r.from)} (${r.from}) depends on ${name(r.to)} (${r.to})`,
        `  capability: ${r.capability}`,
        ...(toJudge ? [] : [`  operations: ${list(r.operationIds, NONE)}`]),
        `  source requirements: ${list(r.sourceRequirementIds, NONE)}`,
        ...(toJudge ? [] : [`  basis: ${r.basis}`, `  mode: ${r.mode}`]),
        `  rationale: ${r.rationale ?? NOT_PROVIDED}`,
      ].join('\n'),
    ),
  );
}

function scenarioSection(scenarios: readonly ScenarioRecord[]): string {
  return section(
    'Scenario walkthrough',
    scenarios.map((s) =>
      [
        `[${s.id}] ${s.name}`,
        `  workflow: ${s.workflowId ?? NONE}; kind: ${s.kind}; status: ${s.status}`,
        `  sources: ${list(s.sources.map((ref) => sourceKey(ref.requirementId, ref.criterionIndex)), NONE)}`,
        `  components: ${list(s.componentIds, NONE)}`,
        `  walkthrough: ${s.walkthrough}`,
        `  uncovered: ${s.uncovered ?? NONE}`,
        `  assumptions: ${list(s.assumptions, NONE)}`,
      ].join('\n'),
    ),
  );
}

const changedSection = (applied: readonly string[]) => section(CHANGED, applied.map((line) => `- ${line}`));

/** Without the earlier walkthrough: it tells how the model was before the changes. */
function toWalkSection(scenarios: readonly ScenarioRecord[]): string {
  return section(
    TO_WALK,
    scenarios.map((s) =>
      [
        `[${s.id}] ${s.name}`,
        `  workflow: ${s.workflowId ?? NONE}; kind: ${s.kind}`,
        `  sources: ${list(s.sources.map((ref) => sourceKey(ref.requirementId, ref.criterionIndex)), NONE)}`,
        `  components: ${list(s.componentIds, NONE)}`,
        `  status before: ${s.status}`,
        `  uncovered before: ${s.uncovered ?? NONE}`,
      ].join('\n'),
    ),
  );
}

const toCheckSection = (concerns: readonly ConcernRecord[]) =>
  section(
    TO_CHECK,
    concerns.map((c) => `[${c.id}] ${c.kind}: ${c.description}\n  components: ${list(c.componentIds, NONE)}; responsibilities: ${list(c.responsibilityIds, NONE)}; requirements: ${list(c.sourceRequirementIds, NONE)}`),
  );

/** Targets the mapping did not mark covered or system-wide, and the targets it left unmapped. */
function mappingSection(mapping: MappingOutput): string {
  const open = mapping.mappings
    .filter((m) => m.status !== 'covered' && m.status !== 'system_wide')
    .map((m) => `- [${sourceKey(m.target.requirementId, m.target.criterionIndex)}] ${m.status}: ${m.uncovered ?? NOT_PROVIDED}`);
  const unmapped = mapping.unmapped.map((ref) => `- [${sourceKey(ref.requirementId, ref.criterionIndex)}] not mapped`);
  return section('Uncovered obligations of the requirement mapping', [...open, ...unmapped]);
}

/** Last, so it is the freshest instruction. */
function languageSection(input: SystemInput, fields: string): string[] {
  const first = input.functional_requirements[0];
  if (!first) return [];
  return [section('Output language', [`Write every ${fields} in the same language as the requirement texts above (the first one is "${first.text}"). Do not translate.`])];
}

const messages = (system: string, sections: string[]): ChatMessage[] => [
  { role: 'system', content: system },
  { role: 'user', content: sections.join('\n\n') },
];

/** Issues earlier passes declined or asked the Solution Architect about; shown only on a recheck. */
function settledSection(settled: readonly SettledIssue[]): string[] {
  if (settled.length === 0) return [];
  return [section('Settled in earlier passes', settled.map((s) => (s.decision === 'ask_ba' ? `- (asked the Solution Architect) ${s.issueText}\n  question: ${s.question}` : `- (declined) ${s.issueText}\n  reason: ${s.reason}`)))];
}

export function buildRelationshipsMessages(input: SystemInput, answers: StepAnswers, analysis: WorkflowAnalysis, components: ComponentsOutput): ChatMessage[] {
  return messages(RELATIONSHIPS_SYSTEM, [...inputSections(input, answers), ...analysisSections(analysis), componentSection(components, analysis), ...languageSection(input, 'capability and rationale')]);
}

/** For the relationships `ids` of `relationships`; the others are the reference. No language section: the answer holds no text. */
export function buildModesMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  relationships: readonly InteractionRecord[],
  ids: readonly string[],
): ChatMessage[] {
  return messages(MODES_SYSTEM, [
    ...inputSections(input, answers),
    ...analysisSections(analysis),
    componentSection(components, analysis),
    relationshipSection(relationships.filter((r) => !ids.includes(r.id)), components, 'Other dependencies of the model'),
    relationshipSection(relationships.filter((r) => ids.includes(r.id)), components, 'Dependencies to judge', true),
  ]);
}

export function buildScenariosMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  relationships: readonly InteractionRecord[],
  settled: readonly SettledIssue[] = [],
): ChatMessage[] {
  return messages(SCENARIOS_SYSTEM, [
    ...inputSections(input, answers),
    ...analysisSections(analysis),
    componentSection(components, analysis),
    relationshipSection(relationships, components),
    ...settledSection(settled),
    ...languageSection(input, 'name, walkthrough, uncovered sentence and assumption'),
  ]);
}

/** `scenarios`: the ones to walk again. `applied`: what the last pass changed, a line per change. */
export function buildRecheckedScenariosMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  relationships: readonly InteractionRecord[],
  scenarios: readonly ScenarioRecord[],
  applied: readonly string[],
): ChatMessage[] {
  return messages(RECHECKED_SCENARIOS_SYSTEM, [
    ...inputSections(input, answers),
    ...analysisSections(analysis),
    componentSection(components, analysis),
    relationshipSection(relationships, components),
    changedSection(applied),
    toWalkSection(scenarios),
    ...languageSection(input, 'walkthrough, uncovered sentence and assumption'),
  ]);
}

export function buildConcernsMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  mapping: MappingOutput,
  relationships: readonly InteractionRecord[],
  scenarios: readonly ScenarioRecord[],
  settled: readonly SettledIssue[] = [],
): ChatMessage[] {
  return messages(CONCERNS_SYSTEM, [
    ...inputSections(input, answers),
    ...analysisSections(analysis),
    componentSection(components, analysis),
    relationshipSection(relationships, components),
    scenarioSection(scenarios),
    mappingSection(mapping),
    ...settledSection(settled),
    ...languageSection(input, 'description'),
  ]);
}

/** `scenarios`: all of them, as they stand on this revision. `concerns`: the ones to check again. */
export function buildRecheckedConcernsMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  mapping: MappingOutput,
  relationships: readonly InteractionRecord[],
  scenarios: readonly ScenarioRecord[],
  concerns: readonly ConcernRecord[],
  applied: readonly string[],
  settled: readonly SettledIssue[] = [],
): ChatMessage[] {
  return messages(RECHECKED_CONCERNS_SYSTEM, [
    ...inputSections(input, answers),
    ...analysisSections(analysis),
    componentSection(components, analysis),
    relationshipSection(relationships, components),
    scenarioSection(scenarios),
    mappingSection(mapping),
    ...settledSection(settled),
    changedSection(applied),
    toCheckSection(concerns),
    ...languageSection(input, 'description'),
  ]);
}
