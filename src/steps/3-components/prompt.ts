import type { AnsweredClarification, StepAnswers } from '../../contracts/clarification.js';
import type { Constraint, Requirement, SystemInput } from '../../contracts/input.js';
import type { OperationRecord, WorkflowAnalysis } from '../../contracts/workflows.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, BOUNDARY_CRITERIA, definitions, OWN_DATA_RULE, PIPELINE_CONTEXT } from '../../contracts/glossary.js';
import type { ChatMessage } from '../../llm/structured.js';
import type { KeptComponent } from './contract.js';

// Text only: no checks, no decisions.

const COMPONENTS_SYSTEM = `You design the first logical component model of a software system from structured Solution Architect requirements. The business operations, the data they read and change, the rules they preserve and the workflows that connect them are already described and listed in the user message with their ids. In this step you propose the initial logical components by grouping those operations. You do not describe relationships or dependencies between components, interfaces, technologies or deployment.

${PIPELINE_CONTEXT}

${definitions('component', 'operation')}

${BOUNDARY_CRITERIA}

The user message holds the whole input, the questions the Solution Architect has already answered, the operations, the workflows and the data.

Rules:
- Group the operations into logical components following the component boundaries above. Do not state any technology or deployment choice.
- A component for a rule shared by several groups has no operation of its own; say in its \`boundaryRationale\` which operations rely on it.
- \`name\`: a short noun phrase for the component.
- \`kind\`: \`component\` for a part of the system being built. Use \`external_system\` for a party outside the system being built that, according to the input, sends data to it or receives data from it through a system of its own (files, messages, results). Add one \`external_system\` for each such party, with no operation of its own. A person who only uses the system's own screens is an actor, not an external system.
- \`purpose\`: one sentence saying what the component is for, in the terms the requirements and the Solution Architect's answers use. Keep details that come only from an assumed answer (for example how data arrives, when it is collected, who may see it) out of \`purpose\` and \`boundaryRationale\`; a later call states them as responsibilities with their basis.
- \`operationIds\`: the operations grouped into the component, chosen from the given ids. Put every operation into exactly one component. Do not describe new operations.
- A component may have no operation only when it carries a technical responsibility that a requirement calls for, or when it is an \`external_system\`.
- \`boundaryRationale\`: the reason these operations belong together and are kept apart from the other components.
- In \`name\`, \`purpose\` and \`boundaryRationale\`, refer to operations, data, workflows and requirements by their names or in plain words. Do not write their ids (such as OP1, D2, W3 or a requirement id) in these texts; ids belong only in \`operationIds\`.
- Describe only what the input and the answers support; treat the Solution Architect's answers as part of the input. Do not invent business facts.
- ${ASSUMED_ANSWERS_RULE.plain}
- Write \`name\`, \`purpose\` and \`boundaryRationale\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

const RESPONSIBILITIES_SYSTEM = `You design the first logical component model of a software system from structured Solution Architect requirements. The initial components are already proposed and listed in the user message with their ids, together with the operations grouped into each. In this step you state what each component is responsible for. You do not change the components.

${PIPELINE_CONTEXT}

${definitions('responsibility', 'basis')}

Rules:
- For each listed component, state what it is responsible for: one short sentence per responsibility, covering the obligations of its operations, their rules and the requirements they rest on.
- \`componentId\`: the component the responsibility belongs to, chosen from the given ids.
- \`text\`: one short sentence stating one responsibility, in plain words. Do not write ids (of components, operations, data, workflows or requirements) in it; ids belong only in \`componentId\` and \`requirementIds\`.
- For a component of kind \`external_system\`, state only what the requirements say it supplies to the system or receives from it.
- \`requirementIds\`: the ids of the requirements the responsibility rests on, chosen from the given ids.
- \`basis\`: \`explicit\`, \`inferred\` or \`unknown\`, as defined above. Leave \`requirementIds\` empty only for an \`inferred\` or \`unknown\` responsibility that no requirement supports.
- ${OWN_DATA_RULE}
- A requirement that states nothing but a quality target, or where or how the system runs, gives no responsibility; a later step analyses it. One that also names a business action, or an interface the system must offer to other systems, gives a responsibility that states it without the target, even when no listed operation covers it.
- Describe only what the input and the answers support; treat the Solution Architect's answers as part of the input. Do not invent business facts, technologies or deployment.
- ${ASSUMED_ANSWERS_RULE.basis}
- Do not describe relationships or dependencies between components.
- Write \`text\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

const NOT_PROVIDED = '(not provided)';
const NONE = '(none)';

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

const list = (items: readonly string[], empty = NOT_PROVIDED) => (items.length === 0 ? empty : items.join('; '));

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

/** Operations, workflows and data of the step 2 analysis; ids missing from a catalog are shown as the id itself. */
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
        [`[${w.id}] ${w.name}`, `  operations: ${list(w.operationIds)}`, ...indented('steps', w.steps), ...indented('conditions', w.conditions), ...indented('exceptions', w.exceptions)].join('\n'),
      ),
    ),
    section('Data', analysis.data.map((d) => [`[${d.id}] ${d.name}`, `  read by: ${list(d.readBy, NONE)}`, `  written by: ${list(d.writtenBy, NONE)}`].join('\n'))),
  ];
}

/** Last, so it is the freshest instruction. */
function languageSection(analysis: WorkflowAnalysis): string[] {
  const first = analysis.operations[0];
  if (!first) return [];
  return [section('Output language', [`Write every name, purpose, rationale and responsibility in the same language as the operation names above (the first one is "${first.name}"). Do not translate.`])];
}

export function buildComponentsMessages(input: SystemInput, answers: StepAnswers, analysis: WorkflowAnalysis): ChatMessage[] {
  const sections = [...inputSections(input, answers), ...analysisSections(analysis), ...languageSection(analysis)];
  return [
    { role: 'system', content: COMPONENTS_SYSTEM },
    { role: 'user', content: sections.join('\n\n') },
  ];
}

export function buildResponsibilitiesMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: readonly KeptComponent[],
): ChatMessage[] {
  const operations = components.map((c) =>
    [
      `[${c.id}] ${c.name}`,
      `  kind: ${c.kind}`,
      `  purpose: ${c.purpose}`,
      `  operations: ${list(c.operationIds.map((id) => `${id} ${analysis.operations.find((o) => o.id === id)?.name ?? ''}`.trim()), NONE)}`,
      `  boundary rationale: ${c.boundaryRationale ?? NOT_PROVIDED}`,
    ].join('\n'),
  );
  const sections = [...inputSections(input, answers), ...analysisSections(analysis), section('Components', operations), ...languageSection(analysis)];
  return [
    { role: 'system', content: RESPONSIBILITIES_SYSTEM },
    { role: 'user', content: sections.join('\n\n') },
  ];
}
