import type { Term } from '../src/contracts/glossary.js';

// The rubric of the LLM judge that grades the two diagrams a run produces: the component model (4.3) and the
// deployment model (4.8). Data only: the judge prompt is rendered from this file, and nothing here calls an LLM.
//
// How it is meant to be used:
// - One verdict per record (`unit`), never one score per diagram. The judge answers a closed question with a
//   verdict, an issue code and evidence; code turns the verdicts into shares.
// - `yes` always means the record meets the criterion, in every criterion.
// - Every `partial` and `no` names one issue from the criterion's closed list. Each issue belongs to one level,
//   so code can catch a verdict that does not match its issue.
// - The judge reads the same definitions the pipeline prompts use (`terms`, from contracts/glossary.ts).
// - The examples use a library lending system that is not one of the cases, so no case is judged against itself.
//
// Not judged by the LLM: anything code can count (a record citing nothing, a component without responsibilities,
// an artifact without a node, a connector without a path) and agreement with a reference architecture.

export type Verdict = 'yes' | 'partial' | 'no' | 'cannot_judge';
export type Diagram = 'component' | 'deployment';

export interface Issue {
  /** The verdict this issue leads to. */
  level: 'partial' | 'no';
  text: string;
}

export interface Example {
  verdict: Verdict;
  /** Key of the criterion's `issues`; absent for `yes` and `cannot_judge`. */
  issue?: string;
  /** What the judge is shown besides the record. */
  given: string;
  /** The record being judged. */
  record: string;
  why: string;
}

export interface Criterion {
  id: string;
  name: string;
  diagram: Diagram;
  /** The closed question; `yes` is the good answer. */
  question: string;
  /** What one verdict is given for. */
  unit: string;
  /** Which records are judged, and which are left to code. */
  scope: string;
  /** What the judge sees for one unit. Nothing else is in the prompt. */
  shown: string[];
  /** Glossary definitions put in front of the criterion. */
  terms: Term[];
  levels: Record<Verdict, string>;
  /** Closed list of reasons for `partial` and `no`. `other` is added to every criterion by `issuesOf`. */
  issues: Record<string, Issue>;
  /** Rules for the cases where two levels both seem to fit, and what the criterion does not look at. */
  boundaries: string[];
  examples: Example[];
}

/** Rules every judge call carries, whatever the criterion. */
export const JUDGE_RULES: string[] = [
  'Judge only from the material shown. Do not use what such a system usually has or needs; something the material does not state is not stated.',
  'Judge each record on its own. A defect in another record, or in the requirements themselves, does not change this verdict.',
  'The material may be in Vietnamese or English. Judge the meaning: a paraphrase or a translation of a statement states it.',
  'An answer marked as assumed was not given by the Solution Architect. It never counts as stated by the requirements.',
  'Judge only what the question asks. Wording, length and writing style are not graded; another criterion covers what this one leaves out.',
  'Give evidence for every verdict: the id of the source read and a quote of at most 25 words copied from it without changes. For `no`, quote the passage that comes closest, or list the ids searched when nothing comes close.',
  'For `partial` and `no`, name exactly one issue from the list of the criterion: the one that decides the verdict. Use `other` only when none fits, and say why in the note.',
  'When two levels both seem to fit after applying the boundary rules, give the lower one and set confidence to `low`.',
  'Use `cannot_judge` only when the material shown is not enough to answer. Being unsure between two levels is not `cannot_judge`.',
  'Confidence is `high` when the verdict is clear, `low` when a careful reader applying this rubric could give another level. Do not force `high`.',
];

/** How code turns verdicts into numbers. One table per criterion; no score across criteria. */
export const SCORING = {
  /** Times each unit is judged; the verdict of a unit is the majority. */
  runs: 3,
  /** A unit without a majority verdict is `disputed`: left out of the shares and listed for the human reviewer. */
  disputed: 'no majority among the runs',
  /** score = (yes + partialWeight · partial) / (yes + partial + no); `cannot_judge` and `disputed` are reported beside it. */
  partialWeight: 0.5,
  /** What goes to the human reviewer besides disputed units. */
  reviewQueue: [
    'a majority verdict with confidence `low` in two or more runs',
    'a quote that is not found in the source it names',
    'a verdict whose level differs from the level of its issue',
    'issue `other`',
  ],
} as const;

const OTHER: Issue = { level: 'no', text: 'None of the listed issues fits; the note says what is wrong. May be given with `partial` or `no`.' };

/** The issues of a criterion plus `other`. */
export const issuesOf = (c: Criterion): Record<string, Issue> => ({ ...c.issues, other: OTHER });

// ------------------------------------------------------------------ the example system
// L1 (functional): A member can borrow a book copy; a copy is on loan to at most one member at a time.
// L2 (functional): A loan lasts 14 days; the member gets a reminder 2 days before the due date.
// L3 (non-functional): Search returns within 1 second with 100 concurrent users.
// L4 (constraint): The system runs on the library's own server; member data must not leave the library's network.
// L5 (constraint): Staff use the system from a web browser.
// L6 (functional): Book records are imported every night from the national catalogue service.
// Actors: Member, Librarian.

// ------------------------------------------------------------------ component diagram

const C1: Criterion = {
  id: 'C1',
  name: 'Citation supports the record',
  diagram: 'component',
  question: 'Do the requirements this record cites support what the record says?',
  unit: 'One responsibility or one relationship.',
  scope: 'Records with basis `explicit` or `inferred` that cite at least one requirement. A record with basis `unknown` claims no support and is skipped; a record that cites nothing is counted by code.',
  shown: [
    'The record: for a responsibility its text and its component (name, purpose); for a relationship the names of `from` and `to`, the capability and the rationale.',
    'Every cited requirement in full: title, text, acceptance criteria.',
    'The answers of the Solution Architect to questions about those requirements, and the assumed answers, marked as assumed.',
  ],
  terms: ['responsibility', 'dependency'],
  levels: {
    yes: 'A cited requirement, acceptance criterion or answer of the Solution Architect states what the record says, or the record is a design reading that follows from what they state, and the record adds no business fact of its own. The `basis` label is not judged here.',
    partial: 'The core of the record is supported, but a part of it is not: it adds a detail the cited text does not state, or it states two things and only one is supported.',
    no: 'The cited text does not support the record: it is about something else, it says the opposite, or the only support is an assumed answer.',
    cannot_judge: 'A cited requirement is not in the material shown.',
  },
  issues: {
    adds_detail: { level: 'partial', text: 'The record adds an actor, a condition, a number, a channel or a data item that the cited text does not state.' },
    covers_part: { level: 'partial', text: 'The record states two obligations or exchanges and the cited text supports only one.' },
    not_supported: { level: 'no', text: 'The cited text is about something else, or supports the record only through an assumed answer.' },
    contradicts: { level: 'no', text: 'The cited text says the opposite of the record.' },
  },
  boundaries: [
    'Several requirements cited: the record is supported when they support it together; a cited requirement that adds nothing does not lower the verdict.',
    'A design reading counts as support only when the step from the text to the record needs no fact the text does not give. "The component that records loans must know the member" follows from L1; "at most 5 loans per member" does not.',
    'Naming the component that carries an obligation is not an added detail: assigning obligations to components is what the model does.',
    'Whether `explicit` should have been `inferred` is C2, not C1.',
  ],
  examples: [
    { verdict: 'yes', given: 'L1.', record: 'Responsibility of Loans, cites L1: "Ensure a copy is on loan to at most one member at a time."', why: 'L1 states this obligation.' },
    { verdict: 'partial', issue: 'adds_detail', given: 'L2.', record: 'Responsibility of Notifications, cites L2: "Email the member a reminder 2 days before the due date."', why: 'L2 states the reminder and the 2 days, but not the channel.' },
    { verdict: 'no', issue: 'not_supported', given: 'L2.', record: 'Responsibility of Loans, cites L2: "Record a fine for each day a loan is overdue."', why: 'L2 says nothing about fines.' },
  ],
};

const C2: Criterion = {
  id: 'C2',
  name: 'The basis label does not overclaim',
  diagram: 'component',
  question: 'Is the `basis` of this record no stronger than what the whole input supports?',
  unit: 'One responsibility or one relationship.',
  scope: 'Records with basis `explicit` or `inferred`, whether or not they cite a requirement. A record with basis `unknown` cannot overclaim and is skipped; code reports the share of `unknown`.',
  shown: [
    'The record with its basis, cited requirement ids and, for a relationship, its rationale.',
    'The whole input: context, actors, every requirement with its acceptance criteria.',
    'Every answer of the Solution Architect, and every assumed answer, marked as assumed.',
  ],
  terms: ['basis', 'responsibility', 'dependency'],
  levels: {
    yes: 'The label is right or more cautious than needed: `explicit` and the input states it; `inferred` and it is a design reading of what the input states (or the input states it outright).',
    partial: 'The record is labelled `explicit`, but the input supports it only as a design reading.',
    no: 'The record is labelled `explicit` or `inferred`, but it holds a business fact the input states nowhere and that cannot be read from it, or it exists only because of an assumed answer. Such a record should be `unknown`, or a question.',
    cannot_judge: 'Not used: the whole input is shown.',
  },
  issues: {
    explicit_is_reading: { level: 'partial', text: 'Labelled `explicit`; the input does not state it but it follows from what the input states. For a relationship: the text does not name the exchange between the two parts.' },
    invented_fact: { level: 'no', text: 'Holds a rule, a number, a role, an outside party, a data item or a technology that the input does not state and that does not follow from it.' },
    assumed_as_stated: { level: 'no', text: 'Exists, or holds a detail, only because of an assumed answer, and is not labelled `unknown`.' },
  },
  boundaries: [
    'The whole input counts here, not only the cited requirements: a record that is stated by a requirement it does not cite is `yes` in C2 (and fails C1).',
    'A relationship is `explicit` only when the text names the exchange between the two parts; one derived from a rule or an obligation is `inferred`.',
    'A label more cautious than needed (`inferred` for something the input states) is `yes`: the criterion is about overclaiming.',
    'The difference between `partial` and `no` is whether the content follows from the input. It follows: `partial`. It does not: `no`.',
  ],
  examples: [
    { verdict: 'yes', given: 'The input (L1–L6).', record: 'Relationship Loans → Notifications, capability "send the due-date reminder", cites L2, basis `inferred`.', why: 'L2 states the reminder but not which parts exchange it; `inferred` is the right label.' },
    { verdict: 'partial', issue: 'explicit_is_reading', given: 'The input (L1–L6).', record: 'The same relationship with basis `explicit`.', why: 'No requirement names an exchange between the two parts.' },
    { verdict: 'no', issue: 'invented_fact', given: 'The input (L1–L6).', record: 'Responsibility of Loans, cites L1, basis `inferred`: "Refuse a loan to a member who already has 5 active loans."', why: 'No requirement states a loan limit, and a limit of 5 cannot be read from L1.' },
  ],
};

const C3: Criterion = {
  id: 'C3',
  name: 'The requirement is realised',
  diagram: 'component',
  question: 'Do the responsibilities of the model, taken together, carry out everything this functional requirement asks for?',
  unit: 'One functional requirement.',
  scope: 'Every functional requirement. Non-functional requirements and constraints are system-wide and are not judged here.',
  shown: [
    'The requirement in full: title, text, acceptance criteria; the answers of the Solution Architect about it.',
    'Every component: name, kind, purpose, responsibilities with their ids.',
    'Not shown: the mapping of step 4. The verdict is a check on the model that does not depend on it.',
  ],
  terms: ['responsibility', 'qualityNeed'],
  levels: {
    yes: 'Every obligation in the text and in the acceptance criteria is carried by at least one responsibility of an internal component. The judge lists, for each obligation, the responsibility ids that carry it.',
    partial: 'The main obligation is carried, but at least one stated obligation, acceptance criterion or condition is carried by no responsibility. The judge quotes what is missing.',
    no: 'No responsibility carries the main obligation of the requirement.',
    cannot_judge: 'The requirement states no obligation that can be told apart (for example a heading without content).',
  },
  issues: {
    obligation_missing: { level: 'partial', text: 'A stated obligation, acceptance criterion or condition has no responsibility; the main obligation has one.' },
    not_realised: { level: 'no', text: 'The main obligation has no responsibility. A component whose name or purpose only mentions the topic does not realise it.' },
  },
  boundaries: [
    'The main obligation is what the title and the first sentence of the text ask for.',
    'A quality target inside the requirement (a response time, a load) is a quality need, not a responsibility: it is never counted as missing.',
    'A responsibility counts whatever its basis; whether it is supported is C1 and C2.',
    'A responsibility of an `external_system` does not realise an obligation of the system being built.',
    'One responsibility may carry several obligations, and several responsibilities in different components may carry one.',
  ],
  examples: [
    { verdict: 'yes', given: 'L1; Loans holds "Record the loan of a copy to a member" and "Ensure a copy is on loan to at most one member at a time".', record: 'L1.', why: 'Borrowing and the one-loan rule each have a responsibility.' },
    { verdict: 'partial', issue: 'obligation_missing', given: 'L2; Loans holds "Set the due date 14 days after the loan starts"; no responsibility mentions a reminder.', record: 'L2.', why: 'The loan period is carried; "a reminder 2 days before the due date" is not.' },
    { verdict: 'no', issue: 'not_realised', given: 'L6; Catalogue holds only "Search book records by title or author".', record: 'L6.', why: 'Nothing imports book records; a component about the catalogue is not enough.' },
  ],
};

const C4: Criterion = {
  id: 'C4',
  name: 'The component is cohesive',
  diagram: 'component',
  question: 'Do the responsibilities of this component all serve the one capability its purpose names?',
  unit: 'One component of kind `component`.',
  scope: 'Components of kind `component` with at least one responsibility. A component without responsibilities is counted by code; external systems are not judged.',
  shown: [
    'The component: name, purpose, responsibilities, boundary rationale.',
    'The name and purpose of every other component, so the judge can say where a stray responsibility belongs.',
  ],
  terms: ['component', 'responsibility'],
  levels: {
    yes: 'The purpose names one business capability, or one technical responsibility that a requirement calls for, and every responsibility serves it.',
    partial: 'Most responsibilities serve one capability, but a minority belong to another capability, or the responsibilities belong together while the purpose describes something narrower or wider. The judge names the responsibility ids that do not belong.',
    no: 'The responsibilities form two or more groups that share neither main data nor a business rule, and no single capability covers most of them.',
    cannot_judge: 'Not used: a component in scope has a purpose and at least one responsibility.',
  },
  issues: {
    stray_responsibility: { level: 'partial', text: 'A minority of the responsibilities belong to another capability; without them the component is cohesive.' },
    purpose_mismatch: { level: 'partial', text: 'The responsibilities belong together, but the purpose does not describe them.' },
    unrelated_capabilities: { level: 'no', text: 'Two or more groups of responsibilities that share neither main data nor a rule.' },
  },
  boundaries: [
    'The number of responsibilities is not a defect, and neither is serving several actors when the operations share data or a rule.',
    'A component that holds one shared rule used by many others (for example who may see which data) is cohesive.',
    'Responsibilities that one rule requires to stay consistent with each other belong together even when they look like different actions (lending and returning a copy).',
    'Between `partial` and `no`: remove the strays. One clear capability remains and holds most responsibilities: `partial`. Otherwise `no`.',
  ],
  examples: [
    { verdict: 'yes', given: 'The other components: Catalogue, Notifications.', record: 'Loans, purpose "Manage the lending of copies": record a loan; ensure one loan per copy; set the due date; record a return.', why: 'All four serve lending and keep the same rule.' },
    { verdict: 'partial', issue: 'stray_responsibility', given: 'The other components: Catalogue, Notifications.', record: 'Loans with the four responsibilities above and "Import book records from the national catalogue service".', why: 'The import belongs to Catalogue; the rest is cohesive.' },
    { verdict: 'no', issue: 'unrelated_capabilities', given: 'No other internal component.', record: 'Library operations: record a loan; import book records every night; manage librarian accounts.', why: 'Three capabilities with different data and no shared rule.' },
  ],
};

const C5: Criterion = {
  id: 'C5',
  name: 'Two components carry different obligations',
  diagram: 'component',
  question: 'Is each obligation of these two components carried by only one of them?',
  unit: 'One unordered pair of components of kind `component`.',
  scope: 'Every pair of components of kind `component` in which both have at least one responsibility: n(n−1)/2 pairs for n such components.',
  shown: ['Both components: name, purpose, responsibilities with their ids.'],
  terms: ['component', 'responsibility', 'dependency'],
  levels: {
    yes: 'No responsibility of one states the same obligation as a responsibility of the other.',
    partial: 'One obligation overlaps in part: the same act on the same data at a different level of detail, or one responsibility contains the other. The judge gives the pair of responsibility ids.',
    no: 'The same obligation (the same act, on the same data, under the same rule) is stated in both, so it is not clear which component owns it; or both purposes describe the same capability.',
    cannot_judge: 'Not used.',
  },
  issues: {
    partial_duplicate: { level: 'partial', text: 'One responsibility of one component covers part of a responsibility of the other.' },
    duplicate_obligation: { level: 'no', text: 'The same obligation is stated in both components.' },
    same_capability: { level: 'no', text: 'The two purposes describe one capability; the components should be one.' },
  },
  boundaries: [
    'The same kind of act on each component\'s own data is not an overlap (each deletes its own records after the retention period).',
    'Applying a rule the other component holds is a dependency, not an overlap: "checks through Access policy that the member may borrow" and "decides whether a member may borrow" are two obligations.',
    'Reading data the other component writes is not an overlap.',
    'Similar wording is not enough: compare the act, the data and the rule.',
  ],
  examples: [
    { verdict: 'yes', given: 'Nothing else.', record: 'Loans "Set the due date 14 days after the loan starts" and Notifications "Send the member a reminder 2 days before the due date".', why: 'Notifications uses the due date; it does not set it.' },
    { verdict: 'partial', issue: 'partial_duplicate', given: 'Nothing else.', record: 'Loans "Work out which loans are due in 2 days and remind their members" and Notifications "Send the member a reminder 2 days before the due date".', why: 'Sending the reminder is in both; working out which loans are due is only in Loans.' },
    { verdict: 'no', issue: 'duplicate_obligation', given: 'Nothing else.', record: 'Loans "Ensure a copy is on loan to at most one member at a time" and Catalogue "Prevent a copy from being lent to two members".', why: 'One rule on the same data, owned twice.' },
  ],
};

const C6: Criterion = {
  id: 'C6',
  name: 'The relationship is a real dependency',
  diagram: 'component',
  question: 'Does `from` need the named capability of `to` to carry out one of its responsibilities, in this direction?',
  unit: 'One relationship.',
  scope: 'Every relationship. This is a check on the relationships the model has; a relationship the model lacks is not found here (C3 and the comparison with a reference cover that).',
  shown: [
    'The relationship: `from`, `to`, capability, rationale.',
    'Both components: name, kind, purpose, responsibilities.',
    'The requirements the relationship cites, in full.',
  ],
  terms: ['dependency', 'component'],
  levels: {
    yes: 'A responsibility of `from` cannot be carried out without the capability; `to` has a responsibility that provides it, or `to` is an external system that the requirements say supplies or receives it; and the component that needs is `from`. The judge names both responsibility ids.',
    partial: 'The need is real and the direction is right, but `to` has no responsibility that provides the capability, or the capability does not say what is needed.',
    no: 'No responsibility of `from` needs anything from `to`, the only ground is shared data or neighbouring workflow steps, or the need runs the other way.',
    cannot_judge: 'One of the two components has no responsibility and is not an external system.',
  },
  issues: {
    provider_missing: { level: 'partial', text: 'No responsibility of `to` provides the capability.' },
    capability_unclear: { level: 'partial', text: 'The capability does not say what `from` needs ("uses", "data", "integration").' },
    no_ground: { level: 'no', text: 'No responsibility of `from` needs `to`, or the two only share data or are consecutive steps of a workflow.' },
    reversed: { level: 'no', text: 'The need runs from `to` to `from`.' },
  },
  boundaries: [
    'Components that apply a shared rule depend on the component that holds it; the holder does not depend on them.',
    'Basis and citation are C1 and C2; `mode` (sync, async) is not judged.',
    'Both `provider_missing` and `capability_unclear` apply: give `provider_missing`.',
  ],
  examples: [
    { verdict: 'yes', given: 'Loans holds "Record the loan of a copy to a member"; Catalogue holds "Keep the record of each copy".', record: 'Loans → Catalogue, capability "confirm that the copy exists".', why: 'Recording a loan needs the copy record that Catalogue keeps.' },
    { verdict: 'partial', issue: 'provider_missing', given: 'Loans holds "Remind the member 2 days before the due date"; Notifications holds only "Keep each member\'s contact address".', record: 'Loans → Notifications, capability "send the reminder".', why: 'Loans needs a reminder sent, but no responsibility of Notifications sends one.' },
    { verdict: 'no', issue: 'reversed', given: 'Access policy holds "Decide whether a member may borrow"; Loans holds "Record the loan of a copy to a member".', record: 'Access policy → Loans, capability "check that the member may borrow".', why: 'Loans needs the decision of Access policy, not the other way round.' },
  ],
};

const C7: Criterion = {
  id: 'C7',
  name: 'The element is a logical component',
  diagram: 'component',
  question: 'Is this element what its `kind` says: a logical component of the system, or an external system?',
  unit: 'One component, of either kind.',
  scope: 'Every component and every external system.',
  shown: [
    'The component: name, kind, purpose, responsibilities.',
    'The context and the actors of the input, and the title and text of every requirement.',
  ],
  terms: ['component'],
  levels: {
    yes: 'Kind `component`: it carries one business capability, or one technical responsibility that a requirement calls for, and is named in the terms of the requirements. Kind `external_system`: the input names it as a party outside the system that sends data to it or receives data from it through a system of its own.',
    partial: 'The element is of the right kind, but its name or purpose names a technology, a layer or a pattern the input does not state; or it is an outside party the input names without saying that it exchanges data through a system of its own.',
    no: 'Kind `component`: it is an actor, a screen, a database or table, a deployable service or node, a code-level unit, or a technical part no requirement calls for. Kind `external_system`: it is an actor who only uses the system\'s own screens, or a part of the system being built.',
    cannot_judge: 'Not used.',
  },
  issues: {
    technology_in_name: { level: 'partial', text: 'The name or purpose names a technology, layer or pattern the input does not state; the responsibilities are logical.' },
    exchange_unstated: { level: 'partial', text: 'External system: the input names the party but does not say it exchanges data through a system of its own.' },
    actor_as_element: { level: 'no', text: 'The element is a person or a role who uses the system.' },
    technical_artifact: { level: 'no', text: 'The element is a screen, a database, a table, a service, a node or a code-level unit.' },
    uncalled_technical_part: { level: 'no', text: 'A technical component no requirement calls for (generic logging, utilities, a gateway).' },
    internal_as_external: { level: 'no', text: 'External system: the element is a part of the system being built.' },
  },
  boundaries: [
    'A technology the input itself names is not `technology_in_name`.',
    'A technical component is called for when a requirement states the obligation it carries (access rules, audit of changes); the requirement need not name the component.',
    'Whether the component is cohesive is C4; this criterion looks only at what kind of thing it is.',
  ],
  examples: [
    { verdict: 'yes', given: 'L1–L6; actors Member, Librarian.', record: 'National catalogue service, kind `external_system`: supplies book records every night.', why: 'L6 names it as an outside party that sends data through its own service.' },
    { verdict: 'partial', issue: 'technology_in_name', given: 'L1–L6; actors Member, Librarian.', record: 'Loan REST service, kind `component`, purpose "Expose lending over a REST API"; its responsibilities are those of lending.', why: 'No requirement names REST; the responsibilities are logical.' },
    { verdict: 'no', issue: 'actor_as_element', given: 'L1–L6; actors Member, Librarian.', record: 'Librarian, kind `component`: lends copies and registers returns.', why: 'The librarian is an actor of the system, not a part of it.' },
  ],
};

// ------------------------------------------------------------------ deployment diagram

/** The fact kinds of stage 4.8, restated for the judge (the pipeline's own wording is in 14-deployment/prompt.ts). */
export const FACT_KINDS: Record<string, string> = {
  runtime: 'a runtime or execution platform the system must use',
  operating_system: 'an operating system the system must run on',
  database_product: 'a database product that must be used for stored data',
  isolation: 'something must run separated from the rest (its own machine, virtual machine or container)',
  location: 'where the system or a part of it runs, or who operates it',
  data_residency: 'where data may be stored or processed, or where it must not be sent; only a restriction on location',
  client: 'a client device or client program people use to work with the system',
  scaling: 'growth or scaling the system must support',
  availability: 'uptime, recovery or redundancy the system must meet',
  load: 'a load, volume or response-time target and its conditions',
  none: 'the requirement states nothing about where or how the system runs',
};

const D1: Criterion = {
  id: 'D1',
  name: 'The requirement states the fact',
  diagram: 'deployment',
  question: 'Does the cited requirement state this deployment fact, as it is recorded?',
  unit: 'One deployment fact.',
  scope: 'Facts whose kind is not `none` and that the reviewer has not rejected. A fact with no requirement is counted by code (STEP14-FACT-WITHOUT-SOURCE).',
  shown: [
    'The fact: kind, appliesTo, statement, basis.',
    'The cited requirement in full; the answers of the Solution Architect about it; the assumed answers, marked as assumed.',
    'The fact kinds (FACT_KINDS), and the ids and names of the quanta and data stores `appliesTo` may name.',
  ],
  terms: [],
  levels: {
    yes: 'The requirement or an answer of the Solution Architect states the fact; the statement adds nothing to it; the kind is the one the definitions give; `appliesTo` is `system` unless the text limits the fact to one quantum or store; the basis does not overclaim.',
    partial: 'The requirement states the fact, but the record is wrong in one respect: an added detail, the kind, the scope or the basis.',
    no: 'The requirement does not state the fact, or states the opposite.',
    cannot_judge: 'The cited requirement is not in the material shown.',
  },
  issues: {
    adds_detail: { level: 'partial', text: 'The statement names a product, platform, cloud, operating system, protocol, version, number or place the text does not name.' },
    wrong_kind: { level: 'partial', text: 'The fact is stated but belongs to another kind (confidentiality recorded as `data_residency`, a response time recorded as `scaling`).' },
    wrong_scope: { level: 'partial', text: '`appliesTo` names a quantum or store although the text speaks of the whole system, or the reverse.' },
    overclaimed_basis: { level: 'partial', text: 'Basis `explicit` for a reading of the text, or a basis other than `unknown` for a fact that rests on an assumed answer.' },
    not_stated: { level: 'no', text: 'The requirement says nothing of the kind.' },
    contradicts: { level: 'no', text: 'The requirement says the opposite.' },
  },
  boundaries: [
    'Several issues apply: give the first that applies in this order: `adds_detail`, `wrong_kind`, `wrong_scope`, `overclaimed_basis`.',
    'Turning "local" or "own machine" into a concrete technology is `adds_detail`.',
    'Who owns data, who may see it, retention and deletion are not `data_residency` or `location` unless the text also restricts where the data is stored, processed or sent. A fact of those kinds built on such a text is `not_stated`.',
    'A quality target that can only be checked once the system runs is still a fact.',
  ],
  examples: [
    { verdict: 'yes', given: 'L4.', record: '{ L4, location, system, "Runs on the library\'s own server", explicit }', why: 'L4 states it, for the whole system, and nothing is added.' },
    { verdict: 'partial', issue: 'adds_detail', given: 'L4.', record: '{ L4, location, system, "Runs on an on-premises Linux server", explicit }', why: 'L4 states the server but no operating system.' },
    { verdict: 'partial', issue: 'wrong_kind', given: 'L3.', record: '{ L3, scaling, system, "Search answers within 1 second with 100 concurrent users", explicit }', why: 'A response-time target under a stated load is `load`, not `scaling`.' },
    { verdict: 'no', issue: 'not_stated', given: 'L3.', record: '{ L3, availability, system, "Search is available 99.9 % of the time", explicit }', why: 'L3 says nothing about availability.' },
  ],
};

const D2: Criterion = {
  id: 'D2',
  name: 'The facts of the requirement are complete',
  diagram: 'deployment',
  question: 'Is every deployment fact this requirement states recorded?',
  unit: 'One requirement shown to the facts call.',
  scope: 'Every non-functional requirement and constraint, and any other requirement the facts call was shown. This is where a wrong `none` is caught.',
  shown: [
    'The requirement in full; the answers of the Solution Architect about it.',
    'Every fact that cites it, including `none`; the fact kinds (FACT_KINDS).',
  ],
  terms: [],
  levels: {
    yes: 'Every statement of the requirement about where or how the system runs is a recorded fact; or the requirement states none and carries only `none`.',
    partial: 'At least one deployment fact of the requirement is recorded and at least one is missed. The judge quotes what is missed.',
    no: 'The requirement states at least one deployment fact and none is recorded.',
    cannot_judge: 'Not used.',
  },
  issues: {
    fact_missed: { level: 'partial', text: 'A stated deployment fact has no record; another one has.' },
    all_missed: { level: 'no', text: 'The requirement states a deployment fact and carries only `none`, or no fact at all.' },
  },
  boundaries: [
    'A fact recorded under the wrong kind still counts as recorded here; the kind is D1.',
    'One fact whose statement holds two statements of the text counts as both recorded.',
    'Ownership, confidentiality, retention and deletion are not deployment facts unless they restrict a location; they are never counted as missed.',
    'A fact the requirement does not state is not asked for: this criterion never rewards extra facts (D1 judges them).',
  ],
  examples: [
    { verdict: 'yes', given: 'Facts citing L4: a `location` fact (own server) and a `data_residency` fact (member data stays in the library\'s network).', record: 'L4.', why: 'Both statements of L4 are recorded.' },
    { verdict: 'partial', issue: 'fact_missed', given: 'Facts citing L4: only the `location` fact.', record: 'L4.', why: '"Member data must not leave the library\'s network" has no fact.' },
    { verdict: 'no', issue: 'all_missed', given: 'Facts citing L5: one fact of kind `none`.', record: 'L5.', why: 'L5 states a client, the web browser.' },
  ],
};

const D3: Criterion = {
  id: 'D3',
  name: 'The model reflects the fact',
  diagram: 'deployment',
  question: 'Does the deployment model respect this fact?',
  unit: 'One deployment fact.',
  scope: 'Facts whose kind is not `none` and that the reviewer has not rejected. Judged whether or not the fact itself is right (D1): the question is what the model does with it.',
  shown: [
    'The fact, with the requirement it cites.',
    'The whole deployment model: environment, nodes, artifacts with the components and data they hold, deployments, communication paths.',
    'The findings of stage 4.8.',
  ],
  terms: [],
  levels: {
    yes: 'An element of the model shows the fact and nothing contradicts it. For `runtime`, `operating_system`, `database_product`, `isolation`, `location`, `client` and `data_residency`: a node, a placement or the environment has the property the fact asks for. For `load`, `scaling` and `availability`: the fact is attached to the artifact or environment it applies to; the model need not add replicas or machines.',
    partial: 'The model does not satisfy the fact, but a finding names the fact or its requirement as unresolved; or an element lists the fact id while its kind or placement does not show it.',
    no: 'The model contradicts the fact and no finding says so, or the fact appears nowhere in the model or the findings.',
    cannot_judge: 'The fact is too vague to say what the model would have to show.',
  },
  issues: {
    flagged_unresolved: { level: 'partial', text: 'Not satisfied by the model; a finding reports it.' },
    linked_only: { level: 'partial', text: 'An element lists the fact id, but nothing about the element shows the fact.' },
    contradicted: { level: 'no', text: 'The model contradicts the fact and no finding reports it.' },
    dropped: { level: 'no', text: 'No element lists or shows the fact and no finding mentions it.' },
  },
  boundaries: [
    'A `data_residency` fact is contradicted when a store holding that data sits on a node outside the environment, or is reached over a path that crosses the boundary, without a finding.',
    'An `isolation` fact is contradicted when the isolated part shares a node with what it must be separated from.',
    'A finding only moves `no` to `partial`; it never makes a `yes`.',
    'A model that goes beyond the fact (two nodes where one would do) is not judged here; D4 judges nodes.',
  ],
  examples: [
    { verdict: 'yes', given: 'Model: stores on the node "Library server" inside the environment; no path that carries a store crosses the boundary.', record: 'Fact F2 { L4, data_residency, "Member data does not leave the library\'s network" }', why: 'All member data stays on a node inside the environment.' },
    { verdict: 'partial', issue: 'flagged_unresolved', given: 'Model: a path from "Library server" to the external node "National catalogue service" carries the store "Members"; finding STEP14-DATA-LEAVES-ENVIRONMENT cites L4.', record: 'Fact F2, as above.', why: 'The model lets member data cross the boundary, and a finding says so.' },
    { verdict: 'no', issue: 'dropped', given: 'Model: one node "Library server"; no client node, no path from a client; no finding cites L5.', record: 'Fact F4 { L5, client, "Staff use a web browser" }', why: 'Nothing in the model or the findings shows the browser.' },
  ],
};

const D4: Criterion = {
  id: 'D4',
  name: 'The node is grounded',
  diagram: 'deployment',
  question: 'Does everything concrete about this node follow from the facts it lists, or is it marked as assumed?',
  unit: 'One node.',
  scope: 'Every node, including nodes a reviewer added.',
  shown: [
    'The node: name, kind, parent, origin, basis, reason, and the facts it lists with their requirement text.',
    'Every other fact, the external systems of the component model, and the quanta with their approved style.',
  ],
  terms: [],
  levels: {
    yes: 'The existence, kind and name of the node follow from the facts it lists; or the node says it is assumed: its basis is not `explicit`, its kind is `unknown` or no more specific than the facts, and its name holds no technology. An external node is grounded by an external system of the component model.',
    partial: 'The node should exist, but its kind is more specific than any fact supports, or its basis is `explicit` while the facts only imply it.',
    no: 'No fact supports the node and it is not marked as assumed, or its name or reason names a product, cloud, vendor or platform no fact names.',
    cannot_judge: 'Not used.',
  },
  issues: {
    kind_too_specific: { level: 'partial', text: 'The kind says more than the facts (`virtual_machine` where the text says "own server").' },
    overclaimed_basis: { level: 'partial', text: 'Basis `explicit`, but no fact states the node; the facts only imply it.' },
    no_ground: { level: 'no', text: 'No fact, external system or stated assumption supports the node.' },
    invented_technology: { level: 'no', text: 'The name or reason names a product, cloud, vendor or platform that no fact names.' },
  },
  boundaries: [
    'One default node for the whole system is grounded when no fact says where the system runs, as long as it is marked as assumed.',
    'A `client_device` node needs a `client` fact; an `external_node` needs an external system.',
    'A node whose reason is the approved style of its quantum is grounded by that decision of the style stage, not by a fact: `yes` when its basis is not `explicit` and its kind and name claim nothing more. Whether the style itself is right is not judged.',
    'A technology named by a fact the node lists is not invented, even when D1 finds that fact wrong.',
    'Where an artifact sits on the node is D5.',
  ],
  examples: [
    { verdict: 'yes', given: 'Fact F1 { L4, location, "Runs on the library\'s own server" }.', record: 'Node "Library server", kind `unknown`, lists F1, basis `explicit`.', why: 'F1 states the server; the kind claims nothing F1 does not say.' },
    { verdict: 'partial', issue: 'kind_too_specific', given: 'Fact F1, as above.', record: 'Node "Library server", kind `virtual_machine`, lists F1.', why: '"Own server" does not say it is a virtual machine.' },
    { verdict: 'no', issue: 'invented_technology', given: 'Fact F1, as above.', record: 'Node "Kubernetes cluster", kind `container`, lists F1.', why: 'No fact names Kubernetes or containers.' },
  ],
};

const D5: Criterion = {
  id: 'D5',
  name: 'The placement is consistent with the facts',
  diagram: 'deployment',
  question: 'Is placing this artifact on this node consistent with every fact that applies to it?',
  unit: 'One deployment (an artifact on a node).',
  scope: 'Every deployment. An artifact without a node is counted by code (STEP14-UNPLACED-ARTIFACT).',
  shown: [
    'The deployment: basis, reason, listed facts.',
    'The artifact: name, kind, the components and data it holds, its quantum. The node: name, kind, parent.',
    'Every fact, with what it applies to (the system, a quantum, a store).',
  ],
  terms: [],
  levels: {
    yes: 'The placement follows from the facts that apply to the artifact; or no fact constrains it and the deployment says so (its basis is not `explicit`).',
    partial: 'No fact is violated, but the deployment claims more than the facts give: basis `explicit` with no fact that says where the artifact runs, or a reason that cites facts which do not say this.',
    no: 'The placement violates a fact that applies to the artifact, its quantum, its data or the system.',
    cannot_judge: 'Not used.',
  },
  issues: {
    overclaimed_basis: { level: 'partial', text: 'Basis `explicit`, but no fact says where this artifact runs.' },
    reason_mismatch: { level: 'partial', text: 'The reason cites facts that do not support the placement.' },
    violates_fact: { level: 'no', text: 'The placement goes against an isolation, location, data residency or client fact.' },
  },
  boundaries: [
    'A fact that applies to `system` applies to every artifact.',
    'A placement that is only one of several the facts allow is `yes` when its basis is `inferred` or `unknown`.',
    'Whether the node itself should exist is D4.',
    'Both `overclaimed_basis` and `reason_mismatch` apply: give `overclaimed_basis`.',
  ],
  examples: [
    { verdict: 'yes', given: 'Fact F4 { L5, client, "Staff use a web browser" }.', record: 'Artifact "Staff web client" on node "Staff browser" (`client_device`), lists F4, basis `explicit`.', why: 'F4 states that the client runs in a browser.' },
    { verdict: 'partial', issue: 'overclaimed_basis', given: 'No `location` or `isolation` fact.', record: 'Artifact "Lending unit" on the default node "Application host", basis `explicit`.', why: 'No fact says where the unit runs; the placement is an assumption.' },
    { verdict: 'no', issue: 'violates_fact', given: 'Fact F2 { L4, data_residency, "Member data does not leave the library\'s network" }.', record: 'Data store "Members" on the external node "National catalogue service".', why: 'Member data would sit outside the library\'s network.' },
  ],
};

export const RUBRIC: Criterion[] = [C1, C2, C3, C4, C5, C6, C7, D1, D2, D3, D4, D5];

export const criteriaOf = (diagram: Diagram): Criterion[] => RUBRIC.filter((c) => c.diagram === diagram);
