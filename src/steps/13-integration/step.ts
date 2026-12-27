import { buildConnectors, buildQuanta, externalLinks, scenarioChecks } from './connectors.js';
import type { CheckRecord, IntegrationOutput, IntegrationResult } from './contract.js';
import { type IntegrationKnowledge, loadIntegrationKnowledge } from './knowledge.js';
import { mismatchChecks } from './mismatch.js';
import { normalizeInput } from './normalize.js';
import { obligations, qualityChecks } from './quality.js';
import { reflexion } from './reflexion.js';
import { numbered } from './rules.js';

// Stage 4.7 (ADR 0007): from the assembled input to the integrated quanta, the connectors between them, the
// system obligations, the scenario checks and three families of checks (reflexion, mismatch, quality), each
// finding labelled in ATAM vocabulary. A pure function; the pipeline reads and writes the artefacts.

export function integrate(raw: unknown, k: IntegrationKnowledge = loadIntegrationKnowledge()): IntegrationResult {
  const { ctx, drafts: normalizing } = normalizeInput(raw);
  if (!ctx) return { output: null, findings: numbered(normalizing) };

  const quanta = buildQuanta(ctx, k);
  const connectors = buildConnectors(ctx);
  const checks = scenarioChecks(ctx, connectors);
  const obligationList = obligations(ctx);
  const reflected = reflexion(ctx);
  const findings = numbered([
    ...normalizing,
    ...reflected.drafts,
    ...mismatchChecks(ctx, quanta, connectors, k),
    ...qualityChecks(ctx, quanta, connectors, checks, obligationList),
  ]);

  const scenarioIds = new Set(ctx.input.scenarios.map((s) => s.id));
  const characteristicIds = new Set(ctx.input.characteristics.map((c) => c.id));
  const affectable = new Set([...quanta.map((q) => q.id), ...connectors.map((c) => c.id)]);
  const records: CheckRecord[] = findings.map((f) => ({
    id: '', findingId: f.id, ruleId: f.ruleId, atamKind: f.atamKind,
    scenarioOrCharacteristicIds: f.relatedIds.filter((id) => scenarioIds.has(id) || characteristicIds.has(id)),
    affects: f.relatedIds.filter((id) => affectable.has(id)), text: f.message,
  }));
  // A connector no risk, sensitivity or trade-off finding names is a non-risk.
  const flagged = new Set(findings.filter((f) => f.atamKind !== 'non_risk').flatMap((f) => f.relatedIds));
  for (const c of connectors) {
    if (flagged.has(c.id)) continue;
    records.push({
      id: '', findingId: null, ruleId: null, atamKind: 'non_risk', scenarioOrCharacteristicIds: [], affects: [c.id, c.fromQuantum, c.toQuantum],
      text: `${c.id} ${c.fromQuantum}→${c.toQuantum} (${c.kind}) has sources, a known mode and no check found a risk on it.`,
    });
  }

  const output: IntegrationOutput = {
    revision: ctx.input.revision,
    selectionId: ctx.input.selection.id,
    quanta,
    connectors,
    externalSystems: externalLinks(ctx),
    obligations: obligationList,
    scenarioChecks: checks,
    checks: records.map((r, i) => ({ ...r, id: `K${i + 1}` })),
    reflexion: reflected.reflexion,
    style: { status: ctx.input.style.status, l1: ctx.input.style.l1, decisionId: ctx.input.style.decisionId },
    provisional: quanta.some((q) => q.style === 'unknown'),
    notes: ctx.notes,
  };
  return { output, findings };
}
