import type { Connector, IntegratedQuantum, ScenarioCheck, SystemObligation } from './contract.js';
import type { Context } from './normalize.js';
import { type Draft, RULES } from './rules.js';

// Quality scenarios and obligations, in ATAM vocabulary (Kazman, Klein & Clements, CMU/SEI-2000-TR-004): who
// carries each NFR and constraint, sync chains under a response-time NFR (sensitivity points), connectors under
// several qualities (trade-off points), open questions, and the readiness of the connectors themselves.

/** A scenario needs this many sync connectors to be a chain (ADR 0007: "two or more"). */
export const SYNC_CHAIN_MIN = 2;
/** Qualities that do not name a quality attribute, so they do not make a trade-off. */
const NO_QUALITY = new Set(['other', 'unknown']);

const sortedQuanta = (ctx: Context, ids: Iterable<string>) => [...new Set(ids)].sort((a, b) => ctx.order.get(a)! - ctx.order.get(b)!);

/** Each NFR and constraint with the quanta that carry it (step 4 mapping, step 6 characteristics). */
export function obligations(ctx: Context): SystemObligation[] {
  const { input } = ctx;
  return input.requirements.filter((r) => r.kind !== 'FR').map((r, i): SystemObligation => {
    const chars = input.characteristics.filter((c) => c.sourceRequirementIds.includes(r.id));
    const maps = input.mapping.filter((m) => m.requirementId === r.id);
    const components = [...maps.flatMap((m) => m.componentIds), ...chars.flatMap((c) => c.componentIds)];
    const quanta = sortedQuanta(ctx, components.map((c) => ctx.quantumOf.get(c)).filter((q): q is string => !!q));
    const whole = maps.find((m) => m.criterionIndex === null)?.status ?? maps[0]?.status ?? null;
    const base = { id: `O${i + 1}`, requirementId: r.id, kind: r.kind as 'NFR' | 'CONSTRAINT', characteristicIds: chars.map((c) => c.id) };
    if (chars.some((c) => c.quality === 'deployment')) {
      return { ...base, scope: 'system', status: 'deployment', basis: `Step 6 reads it as a deployment characteristic (${chars.filter((c) => c.quality === 'deployment').map((c) => c.id).join(', ')}); stage 4.8 reads it for deployment facts.` };
    }
    if (whole === 'system_wide') {
      return { ...base, scope: 'system', status: 'assigned', basis: `Step 4 maps it system-wide${quanta.length ? `; its characteristics touch ${quanta.join(', ')}` : ''}: every quantum carries it.` };
    }
    if (quanta.length) return { ...base, scope: quanta, status: 'assigned', basis: `Mapped to components of ${quanta.join(', ')}.` };
    if (whole === 'unknown' || (whole === null && !chars.length)) {
      return { ...base, scope: [], status: 'unknown', basis: whole === null ? 'No mapping and no characteristic names it.' : 'Step 4 could not tell what carries it.' };
    }
    return { ...base, scope: [], status: 'unassigned', basis: `Step 4 maps it as ${whole ?? 'nothing'} and no characteristic places it on a component.` };
  });
}

/** The component pairs a connector joins: the ends of its dependencies, or the members of its stores in the one quantum and in the other. */
function pairs(ctx: Context, c: Connector): [string, string][] {
  if (c.kind !== 'shared_data') return ctx.input.relationships.filter((r) => c.relationshipIds.includes(r.id)).map((r) => [r.from, r.to]);
  return ctx.input.stores.filter((s) => c.storeIds.includes(s.id)).flatMap((s) => {
    const inQuantum = (q: string) => s.members.filter((m) => ctx.quantumOf.get(m) === q);
    return inQuantum(c.fromQuantum).flatMap((a) => inQuantum(c.toQuantum).map((b): [string, string] => [a, b]));
  });
}

export function qualityChecks(
  ctx: Context, quanta: readonly IntegratedQuantum[], connectors: readonly Connector[], checks: readonly ScenarioCheck[], obligationList: readonly SystemObligation[],
): Draft[] {
  const { input } = ctx;
  const drafts: Draft[] = [];
  const path = (c: Connector) => `/connectors/${connectors.indexOf(c)}`;

  // Sensitivity points: sync chains under a response-time NFR (an NFR behind a `performance` characteristic).
  const nfr = new Set(input.requirements.filter((r) => r.kind === 'NFR').map((r) => r.id));
  const performance = input.characteristics.filter((c) => c.quality === 'performance' && c.sourceRequirementIds.some((id) => nfr.has(id)));
  const responseNfrs = [...new Set(performance.flatMap((c) => c.sourceRequirementIds.filter((id) => nfr.has(id))))];
  if (responseNfrs.length) {
    checks.forEach((check, i) => {
      if (check.syncCrossings < SYNC_CHAIN_MIN) return;
      drafts.push({
        ruleId: RULES.SYNC_CHAIN, severity: 'warning', path: `/scenarios/${i}`, recordId: check.scenarioId, family: 'quality', atamKind: 'sensitivity_point',
        relatedIds: [check.scenarioId, ...check.connectorIds, ...performance.map((c) => c.id), ...responseNfrs],
        message: `Scenario ${check.scenarioId} crosses ${check.syncCrossings} synchronous connectors (${check.connectorIds.join(', ')}) under the response-time requirement ${responseNfrs.join(', ')}: its latency adds up along the chain.`,
      });
    });
  }

  // Trade-off points: a connector under two or more qualities. A need of one end alone is not a need on the connector: it
  // counts when it holds on both ends, or when it comes from a requirement the connector comes from.
  for (const c of connectors) {
    const ends = pairs(ctx, c);
    const chars = input.characteristics.filter((ch) => !NO_QUALITY.has(ch.quality)
      && (ends.some(([a, b]) => ch.componentIds.includes(a) && ch.componentIds.includes(b)) || ch.sourceRequirementIds.some((id) => c.sourceRequirementIds.includes(id))));
    const qualities = [...new Set(chars.map((ch) => ch.quality))];
    if (qualities.length < 2) continue;
    drafts.push({
      ruleId: RULES.TRADEOFF_POINT, severity: 'info', path: path(c), recordId: c.id, family: 'quality', atamKind: 'tradeoff_point',
      relatedIds: [c.id, c.fromQuantum, c.toQuantum, ...chars.map((ch) => ch.id)],
      message: `${c.id} ${c.fromQuantum}→${c.toQuantum} serves ${qualities.join(', ')} (${chars.map((ch) => ch.id).join(', ')}): a choice on this connector moves several qualities at once.`,
    });
  }

  obligationList.forEach((o, i) => {
    if (o.status !== 'unassigned' && o.status !== 'unknown') return;
    drafts.push({
      ruleId: RULES.UNASSIGNED_OBLIGATION, severity: o.status === 'unassigned' ? 'warning' : 'info', path: `/obligations/${i}`, recordId: o.id,
      family: 'quality', atamKind: 'risk', relatedIds: [o.id, o.requirementId, ...o.characteristicIds],
      message: `${o.kind} ${o.requirementId} is carried by no quantum and is not a deployment concern: ${o.basis}`,
    });
  });

  // Open questions that matter to integration: they touch a connector, span quanta or have no component on record. "On record",
  // because older runs did not keep the components of the questions step 7 raised. Those also have ids that look like
  // quanta (Q1), so the id of a question goes into `recordId`, never into `relatedIds`.
  const carried = new Map(connectors.flatMap((c) => c.relationshipIds.map((r) => [r, c.id] as const)));
  const quantaOf = (ids: string[]) => sortedQuanta(ctx, ids.map((id) => ctx.quantumOf.get(id)).filter((q): q is string => !!q));
  const characteristicIds = new Set(input.characteristics.map((c) => c.id));
  /** A need of step 6 without a component is one on the system as a whole. */
  const wholeSystem = new Set(input.characteristics.filter((c) => c.componentIds.length === 0).map((c) => c.id));
  input.openQuestions.forEach((q, i) => {
    const via = [...new Set(q.relationshipIds.map((r) => carried.get(r)).filter((x): x is string => !!x))];
    const on = quantaOf(q.componentIds);
    if (!via.length && on.length < 2 && q.componentIds.length) return;
    const why = via.length ? `touches ${via.join(', ')}` : on.length >= 2 ? `spans ${on.join(', ')}` : wholeSystem.has(q.id) ? 'is about the whole system' : q.neededBy === 'later' ? 'is needed only later' : 'has no component on record';
    drafts.push({
      ruleId: RULES.OPEN_QUESTION, severity: 'info', path: `/openQuestions/${i}`, recordId: q.id, family: 'quality', atamKind: 'risk',
      relatedIds: [...(characteristicIds.has(q.id) ? [q.id] : []), ...via, ...on, ...q.requirementIds],
      message: `Open question ${q.id} ${why}: "${q.question}"${q.assumedAnswer ? ` (assumed: ${q.assumedAnswer})` : ''}.`,
    });
  });
  // Step 6 questions that are not among them already.
  const asked = new Set(input.openQuestions.map((q) => q.id));
  input.characteristics.forEach((ch, i) => {
    if (!ch.question || asked.has(ch.id)) return;
    const on = quantaOf(ch.componentIds);
    if (on.length < 2 && ch.componentIds.length) return;
    drafts.push({
      ruleId: RULES.OPEN_QUESTION, severity: 'info', path: `/characteristics/${i}/question`, recordId: ch.id, family: 'quality', atamKind: 'risk', relatedIds: [ch.id, ...on, ...ch.sourceRequirementIds],
      message: `Characteristic ${ch.id} (${ch.quality}) ${on.length >= 2 ? `spans ${on.join(', ')}` : 'is system-wide'} and still asks: "${ch.question}".`,
    });
  });

  // Readiness of the connectors.
  for (const c of connectors) {
    if (c.kind === 'unknown') {
      drafts.push({
        ruleId: RULES.UNKNOWN_MODE, severity: 'warning', path: path(c), recordId: c.id, family: 'readiness', atamKind: 'risk', relatedIds: [c.id, c.fromQuantum, c.toQuantum, ...c.relationshipIds],
        message: `${c.id} ${c.fromQuantum}→${c.toQuantum} carries ${c.relationshipIds.join(', ')} with an UNKNOWN mode: whether ${c.fromQuantum} waits for ${c.toQuantum} is not known.`,
      });
    }
    if (!c.sourceRequirementIds.length) {
      drafts.push({
        ruleId: RULES.NO_SOURCE_CONNECTOR, severity: 'warning', path: path(c), recordId: c.id, family: 'readiness', atamKind: 'risk', relatedIds: [c.id, c.fromQuantum, c.toQuantum],
        message: `${c.id} ${c.fromQuantum}→${c.toQuantum} (${c.kind}) has no source requirement: ${c.kind === 'shared_data' ? 'it comes from shared step 2 data alone' : `${c.relationshipIds.join(', ')} ${c.relationshipIds.length === 1 ? 'is' : 'are'} inferred without one`}.`,
      });
    }
  }

  const unstyled = quanta.filter((q) => q.style === 'unknown').map((q) => q.id);
  if (unstyled.length) {
    const all = unstyled.length === quanta.length;
    drafts.push({
      ruleId: RULES.NO_APPROVED_STYLE, severity: 'warning', path: '/style', family: 'readiness', atamKind: 'risk', relatedIds: unstyled,
      message: `${all ? 'No quantum has a' : `${unstyled.join(', ')} ${unstyled.length === 1 ? 'has' : 'have'} no`} style from an approved 4.6 bundle${input.style.note ? ` (at this computation: ${input.style.note})` : ''}; style checks are skipped there and the proposal is provisional.`,
    });
  }
  return drafts;
}
