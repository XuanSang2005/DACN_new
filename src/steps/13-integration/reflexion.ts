import type { Reflexion } from './contract.js';
import type { Context } from './normalize.js';
import { type Draft, RULES } from './rules.js';

// Reflexion (Murphy, Notkin & Sullivan 1995) between two independent sources, at model level: the 4.3
// relationships against the edges the reviewer confirmed in 4.5. Comparing the connectors with the relationships they were
// derived from, directly or through the scenarios that name them, would always converge, so that comparison is not made.

const MODE: Record<string, string> = { sync: 'SYNC', async: 'ASYNC', unknown: 'UNKNOWN' };

export function reflexion(ctx: Context): { reflexion: Reflexion; drafts: Draft[] } {
  const { input, quantumOf, internal } = ctx;
  const result: Reflexion = { convergent: [], divergent: [], absent: [] };
  const drafts: Draft[] = [];
  const edges = new Map(input.edges.map((e) => [e.id, e]));
  const relationshipIds = new Set<string>();

  input.relationships.forEach((r, i) => {
    if (!internal.has(r.from) || !internal.has(r.to) || r.from === r.to) return; // 4.5 has no edge for these
    relationshipIds.add(r.id);
    const from = quantumOf.get(r.from);
    const to = quantumOf.get(r.to);
    const crossing = !!from && !!to && from !== to;
    const severity = crossing ? 'warning' : 'info';
    const where = crossing ? `between ${from} and ${to}` : `inside ${from ?? 'no quantum'}`;
    const related = [r.id, ...(crossing ? [from!, to!] : [])];
    const edge = edges.get(r.id);
    if (!edge) {
      result.absent.push(r.id);
      drafts.push({
        ruleId: RULES.ABSENCE, severity, path: `/relationships/${i}`, recordId: r.id, family: 'reflexion', atamKind: 'risk', relatedIds: related,
        message: `${r.id} ${r.from}→${r.to} (${where}) is in revision ${input.revision} but has no edge in the reviewed 4.5 problem: expected but not found.`,
      });
    } else if (r.mode !== 'unknown' && MODE[r.mode] !== edge.mode) { // a mode the model left unknown was answered in 4.5: no disagreement
      result.divergent.push(r.id);
      const why = !r.sourceRequirementIds.length && edge.mode === 'UNKNOWN' ? ' (4.5 starts a relationship with no source requirement as UNKNOWN)' : '';
      drafts.push({
        ruleId: RULES.DIVERGENCE, severity, path: `/relationships/${i}/mode`, recordId: r.id, family: 'reflexion', atamKind: 'risk', relatedIds: related,
        message: `${r.id} ${r.from}→${r.to} (${where}) is ${r.mode} in revision ${input.revision} but ${edge.mode} in the reviewed 4.5 problem${why}.`,
      });
    } else {
      result.convergent.push(r.id);
    }
  });

  input.edges.forEach((e, i) => {
    if (relationshipIds.has(e.id)) return;
    result.divergent.push(e.id);
    drafts.push({
      ruleId: RULES.DIVERGENCE, severity: 'warning', path: `/edges/${i}`, recordId: e.id, family: 'reflexion', atamKind: 'risk', relatedIds: [e.id],
      message: `Edge ${e.id} ${e.source}→${e.target} is in the reviewed 4.5 problem but is no relationship of revision ${input.revision}: found but not expected.`,
    });
  });

  return { reflexion: result, drafts };
}
