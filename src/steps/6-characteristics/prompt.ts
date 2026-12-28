import type { CharacteristicRecord } from '../../contracts/characteristics.js';
import type { AnsweredClarification, StepAnswers } from '../../contracts/clarification.js';
import type { ComponentsOutput } from '../../contracts/components.js';
import type { Constraint, Requirement, SystemInput } from '../../contracts/input.js';
import type { InteractionsOutput } from '../../contracts/interactions.js';
import type { SettledIssue } from '../../contracts/restructure.js';
import type { OperationRecord, WorkflowAnalysis } from '../../contracts/workflows.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, definitions, PIPELINE_CONTEXT } from '../../contracts/glossary.js';
import type { ChatMessage } from '../../llm/structured.js';

// Text only: no checks, no decisions.

const CONTEXT = `You analyse the architectural characteristics of the first logical component model of a software system built from structured Solution Architect requirements. The business operations, the components with their operations and responsibilities, and the dependencies between the components are already listed in the user message with their ids.

${PIPELINE_CONTEXT}`;

const COMMON_RULES = `- Judge only on the input, the answers and the listed model; treat the Solution Architect's answers as part of the input. Do not invent business facts, targets, loads, numbers or technologies the input does not state.
- ${ASSUMED_ANSWERS_RULE.plain}
- In every text field, refer to components, operations and requirements by their names or in plain words. Do not write their ids in these texts; ids belong only in the id fields.`;

const CHARACTERISTICS_SYSTEM = `${CONTEXT} In this step you identify the quality needs the requirements state and judge whether meeting them affects component boundaries, dependencies or coordination. You do not change the model and you do not choose technologies or deployment.

${definitions('qualityNeed', 'systemWide')}

Rules:
- Consider every non-functional requirement and every constraint. A requirement is not automatically an architectural characteristic: state the quality involved and judge its architectural significance. A requirement with no architectural effect still gets a record, with \`architectural\` false.
- Add a record for a functional requirement only when it states a quality need, for example that shared data stays consistent or that an action leaves an audit trail.
- Several requirements that state the same quality need for the same operations may share one record.
- Compare needs across operations, not whole components: \`operationIds\` lists the operations whose needs the record describes, chosen from the given ids; leave it empty when the requirement concerns the system as a whole.
- \`quality\`: the quality involved; \`other\` when none of the offered values fits. \`simplicity\` is about the design (few parts and few concepts), not about how easy the system is to use.
- \`name\`: a short label for the need.
- \`requirementIds\`: the source requirements, chosen from the given ids. Never empty.
- \`goal\`: the expected response and how it is assessed, using only what the requirements and answers state.
- \`conditions\`: the operating conditions (load, period, environment) the goal holds under, as the input states them; null when the input gives none.
- \`architectural\`: true only when meeting the need affects which components exist, which operations sit together, the dependencies between components or how they coordinate; false otherwise, including a constraint that only restricts technology, platform or deployment choices.
- \`effect\`: one or two sentences explaining why the need does or does not affect boundaries, dependencies or coordination. When operations of one component have different needs, say which operations differ and how.
- \`verification\`: how meeting the goal can be checked later; null when the input gives no basis for it.
- \`question\`: one question for the Solution Architect when a goal or condition this analysis needs is missing; null otherwise, also when a question in the user message, answered or not, already asks for it. Do not ask about details that only matter for deployment sizing.
- The metric priorities rank performance metrics only; they do not rank all characteristics.
${COMMON_RULES}
- Write \`name\`, \`goal\`, \`conditions\`, \`effect\`, \`verification\` and \`question\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

const PROPOSALS_SYSTEM = `${CONTEXT} The architectural characteristics are listed too, with the operations each concerns. In this step you propose the boundary changes that differing quality needs justify. A later step decides on them and applies them.

Rules:
- Propose moving operations out of a component only when the listed architectural characteristics show that their needs differ from those of the operations that stay, for example different load growth, availability, security or change needs. Shared data, a long list of operations or a matter of taste is not such a reason.
- Without such a difference, propose nothing. An empty list is a valid and common answer.
- When the user message lists \`Settled in earlier passes\`, do not propose again a move it lists as declined.
- \`componentId\`: the component the operations leave. \`operationIds\`: the operations that move, chosen among the operations that component holds.
- \`targetComponentId\`: the existing component they move to, or \`none\` for a new component.
- \`characteristicIds\`: the architectural characteristics whose differing needs justify the move, chosen from the given ids. Never empty.
- \`reason\`: why the needs of the moving operations differ from those that stay.
- \`benefit\`: how the new boundary could help. It does not prove that the parts can scale or be deployed independently.
- \`tradeoffs\`: the costs compared with keeping the operations together, one sentence each: new dependencies, data freshness, coordination cost, rules that must stay consistent.
- \`assumptions\`: each fact the proposal assumes that the input and the Solution Architect's answers do not state, one sentence each; empty when there is none.
${COMMON_RULES}
- Write \`reason\`, \`benefit\`, \`tradeoffs\` and \`assumptions\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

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
    ...r.acceptance_criteria.map((criterion, index) => `    ${index + 1}. ${criterion}`),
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
    section('Metric priorities (highest first)', input.design_preferences.metric_priorities.map((metric, index) => `${index + 1}. ${metric}`)),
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
  const dataName = (id: string) => analysis.data.find((d) => d.id === id)?.name ?? id;
  const workflowName = (id: string) => analysis.workflows.find((w) => w.id === id)?.name ?? id;
  const block = (op: OperationRecord) =>
    [
      `[${op.id}] ${op.name}`,
      `  actors: ${list(op.actors)}`,
      `  source requirements: ${list([...new Set(op.sources.map((s) => s.requirementId))])}`,
      `  workflows: ${list(op.workflowIds.map(workflowName), NONE)}`,
      `  reads: ${list(op.reads.map(dataName), NONE)}`,
      `  writes: ${list(op.writes.map(dataName), NONE)}`,
    ].join('\n');
  return section('Operations', analysis.operations.map(block));
}

function componentSection(components: ComponentsOutput): string {
  return section(
    'Components',
    components.components.map((c) =>
      [
        `[${c.id}] ${c.name}`,
        `  kind: ${c.kind}`,
        `  purpose: ${c.purpose}`,
        `  boundary rationale: ${c.boundaryRationale ?? NOT_PROVIDED}`,
        `  operations: ${list(c.operationIds, NONE)}`,
        '  responsibilities:',
        ...(c.responsibilities.length === 0 ? [`    ${NONE}`] : c.responsibilities.map((r) => `    - ${r.text}`)),
      ].join('\n'),
    ),
  );
}

function dependencySection(interactions: InteractionsOutput, components: ComponentsOutput): string {
  const name = (id: string) => components.components.find((c) => c.id === id)?.name ?? id;
  return section(
    'Dependencies',
    interactions.relationships.map((r) => `- ${name(r.from)} (${r.from}) depends on ${name(r.to)} (${r.to}) for: ${r.capability} [${r.basis}]`),
  );
}

function characteristicSection(characteristics: readonly CharacteristicRecord[]): string {
  return section(
    'Architectural characteristics',
    characteristics.map((c) =>
      [
        `[${c.id}] ${c.name} (${c.quality})`,
        `  source requirements: ${list(c.sourceRequirementIds, NONE)}`,
        `  operations: ${list(c.operationIds, '(the system as a whole)')}`,
        `  goal: ${c.goal}`,
        `  conditions: ${c.conditions ?? NOT_PROVIDED}`,
        `  effect: ${c.effect}`,
      ].join('\n'),
    ),
  );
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

export function buildCharacteristicsMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  interactions: InteractionsOutput,
  unanswered: readonly Pick<AnsweredClarification, 'question' | 'requirementIds'>[] = [],
): ChatMessage[] {
  return messages(CHARACTERISTICS_SYSTEM, [
    ...inputSections(input, answers),
    ...(unanswered.length === 0 ? [] : [section('Questions already asked, without an answer', unanswered.map((q) => `- [${q.requirementIds.join(', ')}] ${q.question}`))]),
    operationSection(analysis),
    componentSection(components),
    dependencySection(interactions, components),
    ...languageSection(input, 'name, goal, condition, effect, verification and question'),
  ]);
}

export function buildProposalsMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  interactions: InteractionsOutput,
  characteristics: readonly CharacteristicRecord[],
  settled: readonly SettledIssue[] = [],
): ChatMessage[] {
  return messages(PROPOSALS_SYSTEM, [
    ...inputSections(input, answers),
    operationSection(analysis),
    componentSection(components),
    dependencySection(interactions, components),
    characteristicSection(characteristics),
    ...settledSection(settled),
    ...languageSection(input, 'reason, benefit, trade-off and assumption'),
  ]);
}
