// The few words of the landing page, kept apart from its layout. The steps follow the pipeline
// (report 4.2 and 4.3); the figures come from the benchmark on the unseen biking2 case.

export const REPO_URL = 'https://github.com/XuanSang2005/DACN_new';
export const REPORT_URL = `${REPO_URL}/blob/main/docs/report.pdf`;
export const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

/** The side padding every full-width landing section shares. */
export const EDGE = 'px-5 sm:px-8 lg:px-14 xl:px-20';

/** Who does the work at a step: code alone, the LLM checked by code, or a person. */
export type Actor = 'code' | 'llm' | 'person';

export interface Step { mark: string; name: string; line: string; actor: Actor }

export const STEPS: Step[] = [
  { mark: '0', name: 'Requirements', line: 'Structured Solution Architect input, validated.', actor: 'code' },
  { mark: '1', name: 'Clarify', line: 'The Solution Architect answers what is open.', actor: 'person' },
  { mark: '2', name: 'Operations', line: 'Who does what, with which data.', actor: 'llm' },
  { mark: '3', name: 'Components', line: 'A first grouping.', actor: 'llm' },
  { mark: '4', name: 'Mapping', line: 'Every criterion placed.', actor: 'llm' },
  { mark: '5', name: 'Interactions', line: 'Who needs whom.', actor: 'llm' },
  { mark: '6', name: 'Characteristics', line: 'Quality needs, per action.', actor: 'llm' },
  { mark: '7', name: 'Restructure', line: 'Patched, never rewritten.', actor: 'llm' },
  { mark: '8', name: 'Diagram', line: 'PlantUML → SVG.', actor: 'code' },
  { mark: '9', name: 'Review', line: 'You accept it, or change it.', actor: 'person' },
];

export const ACTOR_TEXT: Record<Actor, string> = { code: 'Code', llm: 'LLM, checked by code', person: 'A person' };

export interface Figure { value: number; decimals: number; suffix?: string; label: string; before: string }

export const FIGURES: Figure[] = [
  { value: 7.8, decimals: 1, suffix: '/10', label: 'Blind quality score', before: 'was 5.4' },
  { value: 0, decimals: 0, label: 'Wrong citations', before: 'was 8–12' },
  { value: 1, decimals: 2, label: 'Same grouping, every run', before: 'was 0.67' },
];

export const FEATURES: { title: string; line: string }[] = [
  { title: 'Traced', line: 'Every element names its requirement.' },
  { title: 'Asked, not guessed', line: 'Gaps become questions for the Solution Architect.' },
  { title: 'Assumptions flagged', line: 'Never passed off as answers.' },
  { title: 'Checked by code', line: 'IDs and references, on every call.' },
  { title: 'Revisions kept', line: 'Patch, review, never overwrite.' },
  { title: 'Reproducible', line: 'Replay any run from the cache.' },
];
