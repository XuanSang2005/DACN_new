import { cycles } from '../../core/graph.js';
import type { Connector, IntegratedQuantum } from './contract.js';
import type { IntegrationKnowledge, StyleFeatures } from './knowledge.js';
import type { Context } from './normalize.js';
import { type Draft, RULES } from './rules.js';

// Mismatch and coupling between quanta: synchronous connascence, sync cycles, shared stores, the Horror Story
// saga, style-feature mismatch at a connector (with a suggested bridge, as text only) and the notes of the
// approved L1|L2 pairs.

/** The four bridges of Garlan, Allen & Ockerbloom (1995), "Architectural Mismatch", section 5. */
export const BRIDGES = {
  wrapper: 'wrapper',
  mediator: 'mediator',
  smartConnector: 'smart connector',
  negotiatedInterface: 'negotiated interface',
} as const;

const fmt = (c: Connector) => `${c.id} ${c.fromQuantum}→${c.toQuantum}`;

export function mismatchChecks(ctx: Context, quanta: readonly IntegratedQuantum[], connectors: readonly Connector[], k: IntegrationKnowledge): Draft[] {
  const drafts: Draft[] = [];
  const byId = new Map(quanta.map((q) => [q.id, q]));
  const path = (c: Connector) => `/connectors/${connectors.indexOf(c)}`;

  for (const c of connectors) {
    if (c.kind !== 'call') continue;
    const a = byId.get(c.fromQuantum)!;
    const b = byId.get(c.toQuantum)!;
    const same = a.labels.length === b.labels.length && a.labels.every((l) => b.labels.includes(l));
    if (same) continue;
    drafts.push({
      ruleId: RULES.SYNC_CONNASCENCE, severity: 'warning', path: path(c), recordId: c.id, family: 'mismatch', atamKind: 'risk', relatedIds: [c.id, a.id, b.id],
      message: `${fmt(c)} is a synchronous call between quanta with different characteristics (${a.id}: ${a.labels.join(', ') || 'none'}; ${b.id}: ${b.labels.join(', ') || 'none'}); during the call both must meet the stricter needs, so they are coupled at runtime.`,
    });
  }

  const calls = connectors.filter((c) => c.kind === 'call').map((c) => ({ from: c.fromQuantum, to: c.toQuantum, id: c.id }));
  for (const group of cycles(quanta.map((q) => q.id), calls)) {
    const ids = calls.filter((c) => group.includes(c.from) && group.includes(c.to)).map((c) => c.id);
    drafts.push({
      ruleId: RULES.SYNC_CYCLE, severity: 'warning', path: '/connectors', recordId: ids[0], family: 'mismatch', atamKind: 'risk', relatedIds: [...group, ...ids],
      message: `Quanta ${group.join(', ')} call each other synchronously in a cycle (${ids.join(', ')}); none of them can be deployed, run or fail on its own.`,
    });
  }

  ctx.input.stores.forEach((s, i) => {
    const on = [...new Set(s.members.map((m) => ctx.quantumOf.get(m)).filter((q): q is string => !!q))];
    if (on.length < 2 || s.policy === 'SPLITTABLE') return;
    const shared = connectors.filter((c) => c.kind === 'shared_data' && c.storeIds.includes(s.id)).map((c) => c.id);
    drafts.push({
      ruleId: RULES.SHARED_STORE_ACROSS_QUANTA, severity: 'warning', path: `/stores/${i}`, recordId: s.id, family: 'mismatch', atamKind: 'risk', relatedIds: [s.id, ...on, ...shared],
      bridge: `${BRIDGES.mediator}: one quantum owns ${s.name || s.id} and the others reach it through that quantum's interface`,
      message: `Store ${s.id} ${s.name} (${s.policy}) is used by ${on.join(', ')}; a store shared across quanta ties their deployment and data model together.`,
    });
  });

  for (const c of connectors) {
    if (c.saga !== 'Horror Story') continue;
    drafts.push({
      ruleId: RULES.HORROR_STORY, severity: 'warning', path: path(c), recordId: c.id, family: 'mismatch', atamKind: 'risk', relatedIds: [c.id, c.fromQuantum, c.toQuantum],
      message: `${fmt(c)} is async, atomic and choreographed: the Horror Story saga, which asks for atomic consistency with no coordinator over asynchronous messages.`,
    });
  }

  for (const c of connectors) {
    const a = byId.get(c.fromQuantum)!;
    const b = byId.get(c.toQuantum)!;
    for (const m of featureMismatches(c, a, b, k)) {
      drafts.push({ ruleId: RULES.STYLE_FEATURE_MISMATCH, severity: 'warning', path: path(c), recordId: c.id, family: 'mismatch', atamKind: 'risk', relatedIds: [c.id, a.id, b.id], ...m });
    }
  }

  const l1 = ctx.input.style.l1;
  if (ctx.input.style.status === 'approved' && l1) {
    for (const q of quanta) {
      if (q.style === 'unknown') continue;
      for (const check of k.checks.get(`${l1}|${q.style}`) ?? []) {
        // A check without a question of its own ("—") only says it is counted with another one.
        if ((check.status !== 'note' && check.status !== 'fail') || check.question.trim() === '—') continue;
        drafts.push({
          ruleId: RULES.STYLE_PAIR_NOTE, severity: check.status === 'fail' ? 'warning' : 'info', path: `/quanta/${quanta.indexOf(q)}`, recordId: q.id,
          family: 'mismatch', atamKind: check.status === 'fail' ? 'risk' : 'non_risk', relatedIds: [q.id],
          message: `${l1} | ${q.style} check ${check.id} (${check.status}, ${check.via}): ${check.question} ${check.answer}`,
        });
      }
    }
  }
  return drafts;
}

const has = (f: StyleFeatures, transfer: string) => f.dataTransfers.includes(transfer);
const noTrigger = (f: StyleFeatures) => (f.triggering === 'no' || f.triggering === 'N/A') && !has(f, 'implicit_global_network');

/**
 * Feature mismatches of one connector (Abd-Allah 1996, data-transfer and triggering features; Gacek & Gamble
 * 2008, feature-based detection). Only ends with a known style are checked.
 */
function featureMismatches(c: Connector, a: IntegratedQuantum, b: IntegratedQuantum, k: IntegrationKnowledge): { message: string; bridge: string }[] {
  const fa = a.style === 'unknown' ? undefined : k.features.get(a.style);
  const fb = b.style === 'unknown' ? undefined : k.features.get(b.style);
  const out: { message: string; bridge: string }[] = [];
  if (c.kind === 'message' && fb && noTrigger(fb)) {
    out.push({
      message: `${fmt(c)} sends asynchronous messages into ${b.id} (${b.style}), whose style has no triggering capability and no implicit data transfer: nothing in it reacts to a message.`,
      bridge: `${BRIDGES.smartConnector}: a message consumer at ${b.id}'s boundary that turns each message into a call on its interface`,
    });
  }
  if (c.kind === 'message' && fa && noTrigger(fa)) {
    out.push({
      message: `${fmt(c)} is asynchronous, but ${a.id} (${a.style}) has no triggering capability and no implicit data transfer to emit a message with.`,
      bridge: `${BRIDGES.wrapper}: an adapter around ${a.id} that publishes the message on its behalf (an outbox)`,
    });
  }
  if (c.kind === 'call' && fb && fb.dataTransfers.length > 0 && fb.dataTransfers.every((t) => t === 'implicit_global_network')) {
    out.push({
      message: `${fmt(c)} calls ${b.id} (${b.style}) synchronously, but that style transfers data only by events through an implicit network.`,
      bridge: `${BRIDGES.negotiatedInterface}: agree a request/reply interface on ${b.id}, or make the connector a message`,
    });
  }
  if (c.kind === 'shared_data') {
    for (const [q, f] of [[a, fa], [b, fb]] as const) {
      if (!f || has(f, 'shared_data_variables')) continue;
      out.push({
        message: `${fmt(c)} shares ${c.storeIds.join(', ')}, but ${q.id} (${q.style}) has no shared data variables: its style expects to own its data.`,
        bridge: `${BRIDGES.mediator}: the other quantum reaches the data through ${q.id}'s interface instead of the store`,
      });
    }
  }
  return out;
}
