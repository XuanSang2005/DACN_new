import type { AnswerScope, Confidence, DecisionRecord, ReasonCode, ReviewAnswerValue } from '../../api/types';

// How stage 4.6 writes its ids on screen: style names, scores, and the words of the review card form.

const STYLE_NAME: Record<string, string> = {
  layered: 'Layered',
  modular_monolith: 'Modular monolith',
  pipeline: 'Pipeline',
  microkernel: 'Microkernel',
  service_based: 'Service-based',
  event_driven: 'Event-driven',
  space_based: 'Space-based',
  orchestration_soa: 'Orchestration-driven SOA',
  microservices: 'Microservices',
};

/** `event_driven` → `Event-driven`; an id the table does not know is spelt out the same way. */
export function styleName(id: string | null | undefined): string {
  if (!id) return '–';
  if (STYLE_NAME[id]) return STYLE_NAME[id];
  const words = id.replace(/_(based|driven)\b/g, '-$1').replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A score with 3 decimals; null or not a number is `–`. */
export const fmt3 = (n: number | null | undefined) => (typeof n === 'number' && Number.isFinite(n) ? n.toFixed(3) : '–');

/** A share in whole percent, rounded down as the stage does: one below a limit never reads as the limit. */
export const sharePct = (share: number) => `${Math.floor(share * 100 + 1e-9)} %`;

/** An assumption of the stage in words; one this table does not know is shown as it is. */
export function assumptionText(assumption: string): string {
  if (assumption === 'QUANTUM_IS_DEPLOYMENT_UNIT') return 'Each quantum is deployed as one unit.';
  const reason = /^DISTRIBUTED_WITH_ONE_QUANTUM: (.*)$/s.exec(assumption)?.[1];
  return reason === undefined ? assumption : `The distributed styles are ranked although there is one quantum. Reason given: ${reason}`;
}

/** The engine's flags in words; the code stays in the tooltip. */
const FLAG_LABEL: Record<string, string> = {
  LOW_EVIDENCE: 'low evidence',
  TOSS_UP: 'toss-up',
};
export const flagLabel = (flag: string) => FLAG_LABEL[flag] ?? flag.toLowerCase().replace(/_/g, ' ');

/** `data_integrity` → `data integrity`. */
export const charName = (name: string) => name.replace(/_/g, ' ');

/** The architect's decision, as the readiness strip and the history name it. */
export const DECIDED: Record<DecisionRecord['decision'], string> = { HUMAN_APPROVED: 'Approved', HUMAN_REJECTED: 'Rejected', HUMAN_NO_STYLE: 'No style' };

export const ANSWER_LABEL: Record<ReviewAnswerValue, string> = {
  fits_naturally: 'Fits naturally',
  extra_effort: 'Works with extra effort',
  risky: 'Risky',
  should_not: 'Should not be done',
};
export const CONFIDENCE_LABEL: Record<Confidence, string> = { guess: 'Guess', fairly_sure: 'Fairly sure', very_sure: 'Very sure' };
export const SCOPE_LABEL: Record<AnswerScope, string> = { project: 'This project only', shared: 'Suggest change to shared table' };

/** The meanings of RC1–RC6 are not documented in the repo, so only AGREE gets words. */
export const reasonLabel = (code: ReasonCode) => (code === 'AGREE' ? 'Agree with the card' : code);

/** The components of quantum `Qn` by name: the profile names Q1..Qk after the order of its groups. */
export function quantumMembers(quantumId: string, groups: string[][], names: Map<string, string>): string {
  const n = /^Q(\d+)$/.exec(quantumId)?.[1];
  const group = n ? groups[Number(n) - 1] : undefined;
  return group ? group.map((id) => names.get(id) ?? id).join(', ') : '';
}
