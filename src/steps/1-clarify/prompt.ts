import type { AnsweredClarification } from '../../contracts/clarification.js';
import type { Constraint, Requirement, SystemInput } from '../../contracts/input.js';
import { TERMS } from '../../contracts/glossary.js';
import type { ChatMessage } from '../../llm/structured.js';

// Text only: no checks, no decisions.

const SYSTEM = `You analyse structured Solution Architect requirements before any software component is designed. In this step you only find what is unclear, missing or contradictory in the input. You do not design anything: no components, no technologies, no solutions.

Return a list of issues. Raise an issue only when a later analysis or design decision depends on it, and state that decision in \`affects\`.

Each issue has exactly one kind:
- business_gap: a business fact, a permission, a scope boundary or a quality target is missing, and only the Solution Architect can supply it.
- conflict: two parts of the input contradict each other.
- design_alternative: a choice about structure or technology that the designers will make later. Record it, set \`question\` to null, and do not ask the Solution Architect.

Rules:
- Before raising an issue, check the whole input: the context, the actors, every requirement with its acceptance criteria, the constraints, the metric priorities, the operating conditions and the questions already answered by the Solution Architect. If the information is already there, do not ask for it again.
- For every requirement, check four things: who may perform the action (which actor, with which permission), under which conditions it is allowed, which limits apply, and where each business object it uses comes from (which requirement, actor or party records or supplies it). When one of them is missing and a decision depends on it, raise it.
- Compare every person, role or organisation that a requirement or acceptance criterion names as performing an action with the listed actors. When one is not listed (and is not an external system named in the project details), raise a conflict for that requirement, with \`neededBy\` "component_modelling", and ask the Solution Architect whether it is a new actor or which listed actor it means.
- Never ask again about something covered by the already answered questions. Treat those answers as part of the input.
- \`requirementIds\`: the requirements the issue is about. Leave it empty only when the issue concerns the system as a whole.
- \`summary\`: one sentence saying what is unclear.
- \`question\`: for business_gap and conflict, a question the Solution Architect can answer directly; null for design_alternative. ${TERMS.question}
- \`options\`: for business_gap and conflict, exactly three answers the Solution Architect could give to \`question\`. Each is one complete sentence the Solution Architect could adopt as written. The three exclude each other and cover the realistic range of answers; they are not three wordings of one answer. Do not add "other", "it depends" or "not sure": the Solution Architect can always answer in their own words. Option 1 is always the least answer that agrees with the whole input. It adds nothing the input does not name: no operation, actor capability, data or external party, no link or assignment between things it names, nothing outside the scope listed in the context. It forbids nothing the input does not forbid: an action the input does not name is not offered, rather than prohibited. It denies nothing the input states or offers, including what the input calls optional (when the context calls reservations optional, option 1 offers them). Only on who may do something is it strict: the fewest actors, each limited to what is theirs only when the input says whose a record is. Otherwise each of them may act on every record the action is about. A word like "authorised" or "registered" names who holds a permission and divides no records among them: when the input says that authorised librarians manage loans, option 1 lets each of them manage every loan, not only the loans assigned to or authorised for that librarian. For a "later" question, it sets no number, bound or estimate the input does not give for that same quantity (what the input calls unknown stays unknown). For design_alternative, an empty list.
- \`recommended\`: the position in \`options\` of the answer to go on with if the Solution Architect gives none, by the first rule that applies: (a) for a conflict, the first option that satisfies both statements, if any does; (b) the option that the context, a requirement, acceptance criterion, constraint, operating condition or answered question states or directly implies; the context merely listing an actor or a scope item does not by itself say what that actor may do; (c) otherwise "1". Never pick an option for being the most complete or the most common. "none" for design_alternative.
- \`neededBy\` is one of:
  - "component_modelling": the answer changes which components exist, what each is responsible for, or how they depend on each other.
  - "later": the answer only matters for deployment or runtime decisions (sizing, capacity, infrastructure, operations).
- Merge issues that ask for the same decision into one issue; separate decisions get separate issues. Do not ask about optional details.
- The options are possible answers, not facts: never state one of them as true in \`summary\` or \`affects\`. Do not invent requirements.
- In \`summary\` and \`affects\`, name only concepts that appear in the input. Do not bring in features, policies or technologies the input does not mention.
- Write \`summary\`, \`affects\`, \`question\` and every option in the language the requirement texts are written in. Do not translate and do not switch to another language.
- An empty list is a valid answer when there is nothing to raise.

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
    ...r.acceptance_criteria.map((criterion, index) => `    ${index + 1}. ${criterion}`),
  ].join('\n');
}

function section(title: string, body: string[]): string {
  return `## ${title}\n${body.length === 0 ? '(none)' : body.join('\n')}`;
}

export function buildMessages(input: SystemInput, answered: readonly AnsweredClarification[]): ChatMessage[] {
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
  if (answered.length > 0) {
    sections.push(
      section(
        'Questions already answered by the Solution Architect',
        answered.map((a, index) => `${index + 1}. [${a.requirementIds.join(', ')}] Question: ${a.question}\n   Answer: ${a.answer}`),
      ),
    );
  }
  // Last, so it is the freshest instruction: the system prompt's language rule alone was ignored on mama-crm.
  const first = input.functional_requirements[0];
  if (first) sections.push(section('Output language', [`Write every summary, affects, question and option in the same language as the requirement texts above (the first one is "${first.text}"). Do not translate.`]));
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: sections.join('\n\n') },
  ];
}
