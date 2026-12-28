import type { Constraint, Requirement } from '../../contracts/input.js';
import { ASSUMED_ANSWERS_RULE, ASSUMED_ANSWERS_TITLE } from '../../contracts/glossary.js';
import type { ChatMessage } from '../../llm/structured.js';
import { DEPLOYMENT_QUALITIES, type DeploymentInput } from './contract.js';

// Text only: no checks, no decisions. One call, `deployment-facts` (ADR 0007 point 2).

const SYSTEM = `You read the structured Solution Architect requirements of a software system and list the deployment facts they state. The logical component model is finished, and the components are grouped into quanta (independently deployable groups); the data stores are listed. A later step, which is code, derives the execution environment, the nodes, the placement of the quanta and stores and the communication paths from your facts, and the Solution Architect reviews it. You only record what the requirements say; you never decide where anything runs.

Fact kinds:
- \`runtime\`: a runtime or execution platform the system must use (for example a language runtime and its version).
- \`operating_system\`: an operating system the system must run on.
- \`database_product\`: a database product that must be used for stored data.
- \`isolation\`: something must run separated from the rest, on a node of its own.
- \`location\`: where the system or a part of it runs or who operates it (for example in the library's own building, or by the city's IT department).
- \`data_residency\`: where data may be stored or processed, or a place or party data must not be sent to (for example: personal data is stored only in one country). Only a restriction on location is residency.
- \`client\`: a client device or client program people use to work with the system (for example a self-service kiosk or a phone app). An external system listed below is not a client.
- \`scaling\`: growth or scaling the system must support.
- \`availability\`: uptime, recovery or redundancy the system must meet.
- \`load\`: a load, volume or response-time target and the conditions it holds under.
- \`none\`: the requirement states nothing about where or how the system runs.

Rules:
- Who owns data, who may see or change it, confidentiality, retention and deletion are not \`data_residency\` and not \`location\`: give \`none\` for them unless the same text also restricts where the data is stored, processed or sent.
- Give every listed non-functional requirement and constraint at least one fact; use \`none\` when it states nothing about deployment. A requirement may give several facts of different kinds.
- \`requirementId\`: the requirement the fact comes from, chosen from the given ids. A fact taken from an answer cites the requirement the question was about.
- \`appliesTo\`: \`system\` unless the text limits the fact to the components of one quantum or to one data store; then that quantum's or store's id.
- \`statement\`: one short sentence restating the fact. Name a product, platform, cloud, operating system, protocol or version only when the requirement or answer names it; never add one, never pick a vendor, and never turn "local" or "own machine" into a concrete technology.
- Do not decide nodes, servers, the number of machines or where a quantum runs; do not propose replicas, load balancers or containers the text does not ask for.
- \`basis\`: \`explicit\` when the requirement or an answer of the Solution Architect states the fact; \`inferred\` when it is a reading of what they state; \`unknown\` when the text does not say whether it holds.
- ${ASSUMED_ANSWERS_RULE.basis}
- An answer that says a value is not known or not set gives no fact about that value.
- A quality target that cannot be verified before the system runs is still a fact (\`load\`, \`scaling\` or \`availability\`); record it as stated.
- Write \`statement\` in the language the requirement texts are written in. Do not translate and do not switch to another language.

Answer with JSON only, following the given schema.`;

const NOT_PROVIDED = '(not provided)';
const NONE = '(none)';

const section = (title: string, body: string[]) => `## ${title}\n${body.length === 0 ? NONE : body.join('\n')}`;

function requirementBlock(r: Requirement | Constraint): string {
  return [
    `[${r.id}]${r.title ? ` ${r.title}` : ''}`,
    `  text: ${r.text}`,
    `  priority: ${r.priority ?? NOT_PROVIDED}`,
    r.acceptance_criteria.length === 0 ? `  acceptance criteria: ${NOT_PROVIDED}` : '  acceptance criteria:',
    ...r.acceptance_criteria.map((criterion, index) => `    ${index + 1}. ${criterion}`),
  ].join('\n');
}

/** Step 6 characteristics of the deployment-related qualities. */
export const factCharacteristics = (input: DeploymentInput) => input.characteristics.filter((c) => DEPLOYMENT_QUALITIES.has(c.quality));

/**
 * The requirements the call shows and may cite: every non-functional requirement and constraint, then any other
 * requirement a shown characteristic or later question cites. Their ids are the `requirementId` enum.
 */
export function factRequirements(input: DeploymentInput): (Requirement | Constraint)[] {
  const { functional_requirements: fr, non_functional_requirements: nfr, constraints } = input.input;
  const shown = [...nfr, ...constraints];
  const cited = new Set([...factCharacteristics(input).flatMap((c) => c.sourceRequirementIds), ...input.laterQuestions.flatMap((q) => q.requirementIds)]);
  const others = fr.filter((r) => cited.has(r.id));
  return [...shown, ...others];
}

export function buildFactsMessages(input: DeploymentInput): ChatMessage[] {
  const { input: req } = input;
  const nfrIds = new Set(req.non_functional_requirements.map((r) => r.id));
  const constraintIds = new Set(req.constraints.map((r) => r.id));
  const others = factRequirements(input).filter((r) => !nfrIds.has(r.id) && !constraintIds.has(r.id));
  const names = new Map(input.components.map((c) => [c.id, c.name]));
  const quantumOf = new Map(input.quanta.flatMap((q) => q.componentIds.map((c) => [c, q.id] as const)));

  const answered = input.laterQuestions.filter((q) => q.answer !== null);
  const assumed = input.laterQuestions.filter((q) => q.answer === null && q.assumedAnswer !== null);
  const open = input.laterQuestions.filter((q) => q.answer === null && q.assumedAnswer === null);
  const qa = (q: (typeof input.laterQuestions)[number], answer: string) => `- [${q.requirementIds.join(', ')}] Question: ${q.question}\n  Answer: ${answer}`;

  const sections = [
    `# ${req.title}`,
    section('Context', [req.context]),
    section('Non-functional requirements', req.non_functional_requirements.map(requirementBlock)),
    section('Constraints', req.constraints.map(requirementBlock)),
    ...(others.length ? [section('Other requirements cited below', others.map(requirementBlock))] : []),
    section('Metric priorities (highest first)', req.design_preferences.metric_priorities.map((m, i) => `${i + 1}. ${m}`)),
    section('Operating conditions', Object.entries(req.operating_conditions).map(([key, value]) => `- ${key}: ${value ?? NOT_PROVIDED}`)),
    section('Quality needs found in the component model', factCharacteristics(input).map((c) =>
      `- ${c.name} (${c.quality}; requirements ${c.sourceRequirementIds.join(', ') || NONE}): ${c.goal}${c.conditions ? ` Conditions: ${c.conditions}` : ''}`)),
    section('Questions about operation and deployment answered by the Solution Architect', answered.map((q) => qa(q, q.answer!))),
    ...(assumed.length ? [section(ASSUMED_ANSWERS_TITLE, assumed.map((q) => qa(q, q.assumedAnswer!)))] : []),
    ...(open.length ? [section('Open questions about operation and deployment (no answer yet)', open.map((q) => `- [${q.requirementIds.join(', ')}] ${q.question}`))] : []),
    section('External systems (not clients)', input.components.filter((c) => c.kind === 'external_system').map((c) => `- ${c.name}`)),
    section('Quanta (appliesTo ids)', input.quanta.map((q) => `- ${q.id} ${q.name}: ${q.componentIds.map((c) => names.get(c) ?? c).join('; ')}`)),
    section('Data stores (appliesTo ids)', input.stores.map((s) => {
      const quanta = [...new Set(s.componentIds.map((c) => quantumOf.get(c)).filter(Boolean))];
      return `- ${s.id} ${s.name}${quanta.length ? ` (used by ${quanta.join(', ')})` : ''}`;
    })),
  ];
  const first = factRequirements(input)[0];
  if (first) sections.push(section('Output language', [`Write every statement in the same language as the requirement texts above (the first one is "${first.text}"). Do not translate.`]));
  return [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: sections.join('\n\n') },
  ];
}
