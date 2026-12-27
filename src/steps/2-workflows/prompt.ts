import type { AnsweredClarification } from '../../contracts/clarification.js';
import type { Constraint, Requirement, SystemInput } from '../../contracts/input.js';
import type { WorkflowAnalysis } from '../../contracts/workflows.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE, QUALITY_TARGET } from '../../contracts/glossary.js';
import type { ChatMessage } from '../../llm/structured.js';
import { type KeptOperation, sourceKey } from './contract.js';

// Text only: no checks, no decisions.

/** The answers a step is given: the Solution Architect's own, and the ones the pipeline assumed for questions the Solution Architect has not answered. */
export interface Answers {
  answered: readonly AnsweredClarification[];
  assumed: readonly AnsweredClarification[];
}

/** What earlier operations calls produced, shown to a later call so it neither repeats nor renames it. */
export interface Described {
  operations: readonly KeptOperation[];
  /** Data names already used, each once. */
  dataNames: readonly string[];
  /** Rule texts already worded, each once. */
  ruleTexts: readonly string[];
}

/** Which requirements an operations call describes. */
export type OperationsScope = 'functional' | 'non-functional';

const ROLE = `You analyse structured Solution Architect requirements before any software component is designed. In this step you describe the business operations the requirements call for: who performs each operation, the business data it reads or changes, and the business rules it must preserve. You do not design anything: no components, no database schemas, no transactions, no technologies, no deployment.`;

const TASK: Record<OperationsScope, string> = {
  functional: `The user message holds the whole input, the questions the Solution Architect has answered, and a final list \`Requirements to describe now\` of functional requirements. Return the operations those listed requirements call for; use the rest of the input as context. Do not repeat an operation listed under \`Operations already described\`. Non-functional requirements and constraints are handled in a separate call: do not cite them, leave an action that only they name to that call, and do not turn a quality target or a runtime or deployment constraint into an operation or a rule.`,
  'non-functional': `The functional requirements are already described: their operations are listed under \`Operations already described\`. The final list \`Requirements to describe now\` holds the non-functional requirements and constraints. One that states nothing but a ${QUALITY_TARGET}, where or how the system runs or is built, or what must never happen, calls for no operation: return none for it, and do not turn it into an operation such as protecting, keeping or ensuring something; a later step analyses it. One that also names a business action no listed operation performs, for example printing a loan receipt within five seconds or a member renewing only their own loans, calls for that operation, described without the target: it cites that requirement in \`sources\`, and the business rule the requirement states goes into its \`rules\`. An interface the system must offer to other systems is not an operation either: a later step states it. Never repeat or restate a listed operation.`,
};

const OPERATION_RULES = `Rules:
- Describe only behaviour supported by the input and the answers; treat the Solution Architect's answers as part of the input.
- ${ASSUMED_ANSWERS_RULE.plain}
- Do not invent business facts, actors, data, rules, conditions, exceptions or limits; when the input does not say something, leave it out.
- \`name\`: a short verb phrase for one business operation.
- \`actors\`: who performs the operation, chosen from the given list. Leave it empty when the input does not say who performs it. Use \`system\` only for behaviour the system starts by itself; do not create an external actor for it, and do not use \`system\` for an operation an actor starts.
- \`reads\`: the business data the operation reads or checks, including the data its \`rules\` depend on; \`writes\`: the business data it creates or changes. Name each data item in the words of the requirements, one short noun phrase, and use the same name for the same data in every operation. Name the data item itself: a state, a status or a version in one state of a data item is not a separate data item (write "Loan", not "Loan status" or "Overdue loan"). When the data is listed under \`Data already named\`, use exactly that name. This is logical data, not tables or fields.
- \`rules\`: the business rules the operation must preserve, one short sentence each, taken from the listed requirements, their acceptance criteria and the answers. One business rule is one entry, worded once: do not add several wordings or fragments of the same rule (a requirement text and an acceptance criterion that say the same thing give one rule). When the rule is listed under \`Rules already worded\`, use exactly that text.
- \`sources\`: every requirement and acceptance criterion the operation rests on, chosen from the offered keys; a requirement is cited by its id, an acceptance criterion by the key shown in brackets in front of it.
- \`basis\`: how the action itself is supported. \`explicit\` when a requirement, an acceptance criterion or an answer of the Solution Architect names this action (for example "a member can renew a loan" names renewing a loan). \`inferred\` when you derived the action yourself, for example because a rule or a data item implies it (when the only text is "a book copy is on loan to at most one member", checking the copy is inferred). \`unknown\` when the operation exists only because of an assumed answer; it then cites the requirement the question was about. Judge the action only: who performs it, its data and its rules do not change the basis.
- Write \`name\`, \`reads\`, \`writes\` and \`rules\` in the language the requirement texts are written in. Do not translate and do not switch to another language.
- An empty list is a valid answer.

Answer with JSON only, following the given schema.`;

const operationsSystem = (scope: OperationsScope) => `${ROLE}\n\n${TASK[scope]}\n\n${OPERATION_RULES}`;

const WORKFLOWS_SYSTEM = `You analyse structured Solution Architect requirements before any software component is designed. The business operations are already described and listed in the user message with their ids. In this step you describe the workflows that connect them. A workflow is a light description: the operations it uses in order, its steps, its conditions and its exceptions, each as short text. You do not design anything: no components, no database schemas, no transactions, no technologies, no deployment.

Rules:
- Describe only behaviour supported by the input and the answers; treat the Solution Architect's answers as part of the input.
- ${ASSUMED_ANSWERS_RULE.plain}
- Do not invent business facts, actors, data, rules, conditions, exceptions or limits; leave \`conditions\` or \`exceptions\` empty when the input gives none.
- \`name\`: a short name for the workflow.
- \`operationIds\`: the operations of the workflow in the order they happen, chosen from the given ids; do not describe new operations.
- \`steps\`: the steps in order, one short sentence each.
- \`conditions\`: what must hold for the workflow or a step to go ahead.
- \`exceptions\`: what happens when a condition does not hold or a step cannot complete. A ${QUALITY_TARGET} is neither a condition nor an exception; a later step analyses it.
- \`sources\`: every requirement and acceptance criterion the workflow rests on (requirement id, or the key in brackets in front of a criterion).
- Put every listed operation into a workflow when the input supports one.
- Write \`name\`, \`steps\`, \`conditions\` and \`exceptions\` in the language the requirement texts and the operation names are written in. Do not translate and do not switch to another language.
- An empty list is a valid answer.

Answer with JSON only, following the given schema.`;

const DATA_POLICY_SYSTEM = `You analyse structured Solution Architect requirements before any software component is designed. The business operations, the business data they read or change, and the business rules they keep are already described; the user message lists every data item with its id, the operations that read or change it, and those operations' rules. In this step you judge, for each data item, whether the business rules require all its uses to work on one consistent, current version. You do not design anything: no components, no databases, no tables, no transactions, no technologies, no deployment.

For each listed data item choose \`policy\`:
- \`keep_shared\`: a stated business rule (a requirement, an acceptance criterion or an answer of the Solution Architect) requires every operation that reads or changes this data item to act on one consistent, current version at the moment it acts. For example, "a book copy is on loan to at most one member" means the copies and the loans must be checked and changed together, so both are keep_shared. An order of steps (one is finished before another starts) is not such a rule.
- \`splittable\`: no rule needs that; the uses of this data item may be kept apart or may see a slightly older version. Typical cases: a history or log that is only added to, a report, read-only reference data, data only one operation touches.
- \`unknown\`: the input does not show which of the two holds, or the only rule that calls for one current version, listed or not, comes from an assumed answer.

Rules:
- Judge business consistency only, from the requirements, their acceptance criteria, the answers and the listed rules. Do not reason about storage, performance or technology.
- ${ASSUMED_ANSWERS_RULE.plain}
- Do not invent business facts or rules; when the input does not show it, choose \`unknown\`.
- \`id\`: the id of the data item, chosen from the given ids. Return every listed data item exactly once.
- \`reason\`: one short sentence naming the rule or the fact behind the choice. For \`unknown\`, name the assumed answer that calls for one current version, or leave it empty when none does.
- Write \`reason\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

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
    ...r.acceptance_criteria.map((criterion, index) => `    [${sourceKey(r.id, index)}] ${criterion}`),
  ].join('\n');
}

function section(title: string, body: string[]): string {
  return `## ${title}\n${body.length === 0 ? '(none)' : body.join('\n')}`;
}

const answerLines = (list: readonly AnsweredClarification[]) => list.map((a, index) => `${index + 1}. [${a.requirementIds.join(', ')}] Question: ${a.question}\n   Answer: ${a.answer}`);

/** The whole input and the answers, as Markdown sections. */
function inputSections(input: SystemInput, answers: Answers): string[] {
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
  if (answers.assumed.length > 0) sections.push(section(ASSUMED_ANSWERS_TITLE, answerLines(answers.assumed)));
  return sections;
}

export function buildOperationsMessages(input: SystemInput, answers: Answers, batch: readonly string[], described: Described, scope: OperationsScope): ChatMessage[] {
  const sections = inputSections(input, answers);
  if (described.operations.length > 0) sections.push(section('Operations already described', described.operations.map((k) => `- ${k.id}: ${k.name}`)));
  if (described.dataNames.length > 0) sections.push(section('Data already named', described.dataNames.map((name) => `- ${name}`)));
  if (described.ruleTexts.length > 0) sections.push(section('Rules already worded', described.ruleTexts.map((text) => `- ${text}`)));
  sections.push(section('Requirements to describe now', batch.map((id) => `- ${id}`)));
  return [
    { role: 'system', content: operationsSystem(scope) },
    { role: 'user', content: sections.join('\n\n') },
  ];
}

export function buildWorkflowsMessages(input: SystemInput, answers: Answers, kept: readonly KeptOperation[]): ChatMessage[] {
  const list = (items: readonly string[]) => (items.length === 0 ? NOT_PROVIDED : items.join('; '));
  const sections = inputSections(input, answers);
  sections.push(
    section(
      'Operations',
      kept.map((k) =>
        [`[${k.id}] ${k.name}`, `  actors: ${list(k.actors)}`, `  sources: ${list(k.sources)}`, `  reads: ${list(k.reads)}`, `  writes: ${list(k.writes)}`, `  rules: ${list(k.rules)}`].join('\n'),
      ),
    ),
  );
  // Last, so it is the freshest instruction: the system prompt's language rule alone was ignored on mama-crm.
  if (kept[0]) sections.push(section('Output language', [`Write every name, step, condition and exception in the same language as the operation names above (the first one is "${kept[0].name}"). Do not translate.`]));
  return [
    { role: 'system', content: WORKFLOWS_SYSTEM },
    { role: 'user', content: sections.join('\n\n') },
  ];
}

/** Each data item with the operations that read or change it (by name) and those operations' rules, after the whole input. */
export function buildDataPolicyMessages(input: SystemInput, answers: Answers, analysis: Pick<WorkflowAnalysis, 'operations' | 'data' | 'rules'>): ChatMessage[] {
  const operationName = new Map(analysis.operations.map((op) => [op.id, op.name]));
  const ruleText = new Map(analysis.rules.map((rule) => [rule.id, rule.text]));
  const names = (ids: readonly string[]) => (ids.length === 0 ? NOT_PROVIDED : ids.map((id) => operationName.get(id) ?? id).join('; '));
  const sections = inputSections(input, answers);
  sections.push(
    section(
      'Data',
      analysis.data.map((d) => {
        const users = new Set([...d.readBy, ...d.writtenBy]);
        const ruleIds = [...new Set(analysis.operations.filter((op) => users.has(op.id)).flatMap((op) => op.ruleIds))];
        return [
          `[${d.id}] ${d.name}`,
          `  read by: ${names(d.readBy)}`,
          `  changed by: ${names(d.writtenBy)}`,
          ruleIds.length === 0 ? `  rules of these operations: ${NOT_PROVIDED}` : '  rules of these operations:',
          ...ruleIds.map((id) => `    - ${ruleText.get(id) ?? id}`),
        ].join('\n');
      }),
    ),
  );
  // Last, so it is the freshest instruction, as in the workflows call.
  const first = [...input.functional_requirements, ...input.non_functional_requirements, ...input.constraints][0];
  if (first) sections.push(section('Output language', [`Write every reason in the same language as the requirement texts (the first one is "${first.text}"). Do not translate.`]));
  return [
    { role: 'system', content: DATA_POLICY_SYSTEM },
    { role: 'user', content: sections.join('\n\n') },
  ];
}
