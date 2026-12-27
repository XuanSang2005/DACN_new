import type { AnsweredClarification, StepAnswers } from '../../contracts/clarification.js';
import type { ComponentsOutput } from '../../contracts/components.js';
import type { Constraint, Requirement, SystemInput } from '../../contracts/input.js';
import type { WorkflowAnalysis } from '../../contracts/workflows.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, COVERAGE_RULE, definitions, PIPELINE_CONTEXT } from '../../contracts/glossary.js';
import type { ChatMessage } from '../../llm/structured.js';
import { targetKey } from './contract.js';

// Text only: no checks, no decisions.

const SYSTEM = `You check how well the first logical component model of a software system represents its structured Solution Architect requirements. The components are already proposed and listed in the user message with their ids, their operations and their responsibilities. In this step you assign each listed target (a requirement as a whole, or one of its acceptance criteria) to the component responsibilities that carry it, and you judge whether those responsibilities state the whole obligation. You do not change the components.

${PIPELINE_CONTEXT}

${definitions('responsibility', 'systemWide')}

The user message holds the whole input, the questions the Solution Architect has already answered, the components, and a final list \`Targets to map now\`. Return exactly one record for each listed target: each requirement as a whole and each of its acceptance criteria separately. Use the rest of the input as context.

Rules:
- \`target\`: the key of the target, chosen from the given keys. A requirement is named by its id, an acceptance criterion by the key shown in brackets in front of it.
- \`primaryResponsibilityIds\`: the responsibilities that carry the obligation, chosen only from the given responsibility ids.
- \`supportingResponsibilityIds\`: other responsibilities the obligation also needs, chosen only from the given responsibility ids. Never put the same id in both lists.
- A requirement may involve several components, and a component may serve several requirements.
- \`status\`: \`covered\` when the listed responsibilities state the whole obligation; \`partial\` when they state only part of it; \`not_covered\` when no responsibility states it; \`system_wide\` when the requirement is system-wide as defined above. For a \`system_wide\` target, responsibilities it directly restricts may be listed as supporting.
- ${COVERAGE_RULE}
- A responsibility that cites the requirement id is not by itself coverage: the text of the responsibility must actually state the obligation.
- \`uncovered\`: one sentence stating the part of the obligation that no responsibility represents. Required for \`partial\` and \`not_covered\`; null otherwise.
- Judge only on the input, the answers and the listed components; treat the Solution Architect's answers as part of the input. Do not invent business facts, responsibilities, components or technologies, and do not propose changes to the components.
- ${ASSUMED_ANSWERS_RULE.plain}
- Write \`uncovered\` in the language the requirement texts are written in. Do not translate.

Answer with JSON only, following the given schema.`;

const NOT_PROVIDED = '(not provided)';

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
  return `## ${title}\n${body.length === 0 ? '(none)' : body.join('\n')}`;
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

function componentBlocks(components: ComponentsOutput, analysis: WorkflowAnalysis): string {
  const names = new Map(analysis.operations.map((o) => [o.id, o.name]));
  const blocks = components.components.map((c) => {
    const operations = c.operationIds.map((id) => (names.has(id) ? `${id} ${names.get(id)}` : id));
    return [
      `[${c.id}] ${c.name}`,
      `  kind: ${c.kind}`,
      `  purpose: ${c.purpose}`,
      `  boundary rationale: ${c.boundaryRationale ?? NOT_PROVIDED}`,
      `  operations: ${operations.length === 0 ? '(none)' : operations.join('; ')}`,
      '  responsibilities:',
      ...(c.responsibilities.length === 0
        ? ['    (none)']
        : c.responsibilities.flatMap((r) => [
            `    [${r.id}] ${r.text}`,
            `      source requirements: ${r.sourceRequirementIds.length === 0 ? '(none)' : r.sourceRequirementIds.join(', ')}`,
            `      basis: ${r.basis}`,
          ])),
    ].join('\n');
  });
  return section('Components', blocks);
}

export function buildMappingsMessages(
  input: SystemInput,
  answers: StepAnswers,
  analysis: WorkflowAnalysis,
  components: ComponentsOutput,
  batch: readonly string[],
): ChatMessage[] {
  const sections = inputSections(input, answers);
  sections.push(componentBlocks(components, analysis));
  sections.push(section('Targets to map now', batch.map((key) => `- ${key}`)));
  // Last, so it is the freshest instruction.
  const first = input.functional_requirements[0];
  if (first) sections.push(section('Output language', [`Write every \`uncovered\` sentence in the same language as the requirement texts above (the first one is "${first.text}"). Do not translate.`]));
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: sections.join('\n\n') },
  ];
}
