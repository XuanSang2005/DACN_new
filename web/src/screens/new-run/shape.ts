// The input as the form and the messages know it: its lists, the fields of a record, and what each is called in a sentence.
// The keys are those of src/contracts/input.ts; the metrics, conditions and project details are in records/input.ts.

export const LISTS = ['functional_requirements', 'non_functional_requirements', 'constraints'] as const;
export type List = (typeof LISTS)[number];
export const PRIORITIES = ['must', 'should', 'could'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const DETAILS = ['trigger', 'data', 'business_rules', 'exceptions'] as const;
export type Detail = (typeof DETAILS)[number];

export const TOP_FIELDS: readonly string[] = ['schema_version', 'title', 'context', 'actors', ...LISTS, 'design_preferences', 'operating_conditions', 'project_details'];
export const RECORD_FIELDS: readonly string[] = ['id', 'title', 'text', 'priority', 'acceptance_criteria', 'group', 'details'];

interface ListWords {
  /** The list, and one record of it. */
  name: string;
  one: string;
  /** What the text of a record says, with an example. */
  text: string;
  example: string;
  /** The start of the ids given to its records. */
  prefix: string;
}
export const LIST: Record<List, ListWords> = {
  functional_requirements: {
    name: 'Functional requirements', one: 'functional requirement', text: 'what the system must do', example: 'A member renews a loan before its due date.', prefix: 'FR',
  },
  non_functional_requirements: {
    name: 'Non-functional requirements', one: 'non-functional requirement', text: 'which quality is expected', example: '95 percent of the searches answer within 2 seconds.', prefix: 'NFR',
  },
  constraints: {
    name: 'Constraints', one: 'constraint', text: 'what every design must respect', example: 'Personal data stays on the servers of the library.', prefix: 'CON',
  },
};
export const DETAIL_NAME: Record<Detail, string> = { trigger: 'Trigger', data: 'Data', business_rules: 'Business rules', exceptions: 'Exceptions' };

export const isList = (name: unknown): name is List => LISTS.includes(name as List);
/** A record in a sentence: its id, or its place in the list while it has none. */
export const recordName = (id: unknown, list: List, index: number): string => (typeof id === 'string' && id.trim() !== '' ? id.trim() : `${LIST[list].one} ${index + 1}`);
