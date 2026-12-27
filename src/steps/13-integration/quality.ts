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
      return { ...base, scope: 'system', status: 'deployment', basis: `Step 6 reads it as a deployment characteristic (${chars.filter((c) => c.quality === 'deployment').map((c) => c.id).join(', ')}); stage 4.8 places it.` };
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

/** Components a connector touches: the ends of its relationships and the members of its stores. */
function touched(ctx: Context, c: Connector): Set<string> {
  const rels = new Map(ctx.input.relationships.map((r) => [r.id, r]));
  const out = new Set<string>();
  for (const id of c.relationshipIds) {
    const r = rels.get(id);
    if (r) { out.add(r.from); out.add(r.to); }
  }
  for (const s of ctx.input.stores) if (c.storeIds.includes(s.id)) for (const m of s.members) out.add(m);
  return out;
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

  // Trade-off points: a connector touched by characteristics of two or more qualities.
  for (const c of connectors) {
    const on = touched(ctx, c);
    const chars = input.characteristics.filter((ch) => !NO_QUALITY.has(ch.quality) && ch.componentIds.some((id) => on.has(id)));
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

  // Open questions that matter to integration: they touch a connector, span quanta or name no component.
  const carried = new Map(connectors.flatMap((c) => c.relationshipIds.map((r) => [r, c.id] as const)));
  const quantaOf = (ids: string[]) => sortedQuanta(ctx, ids.map((id) => ctx.quantumOf.get(id)).filter((q): q is string => !!q));
  input.openQuestions.forEach((q, i) => {
    const via = [...new Set(q.relationshipIds.map((r) => carried.get(r)).filter((x): x is string => !!x))];
    const on = quantaOf(q.componentIds);
    if (!via.length && on.length < 2 && q.componentIds.length) return;
    const why = via.length ? `touches ${via.join(', ')}` : on.length >= 2 ? `spans ${on.join(', ')}` : 'names no component (system-wide or for later)';
    drafts.push({
      ruleId: RULES.OPEN_QUESTION, severity: 'info', path: `/openQuestions/${i}`, recordId: q.id, family: 'quality', atamKind: 'risk', relatedIds: [q.id, ...via, ...on, ...q.requirementIds],
      message: `Open question ${q.id} ${why}: "${q.question}"${q.assumedAnswer ? ` (assumed: ${q.assumedAnswer})` : ''}.`,
    });
  });
  input.characteristics.forEach((ch, i) => {
    if (!ch.question) return;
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
      message: `${all ? 'No quantum has' : `${unstyled.join(', ')} ${unstyled.length === 1 ? 'has' : 'have'}`} a style from an approved 4.6 bundle${input.style.note ? ` (at this computation: ${input.style.note})` : ''}; style checks are skipped there and the proposal is provisional.`,
    });
  }
  return drafts;
}
