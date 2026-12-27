import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { DeploymentInput } from './contract.js';
import { clinicInput, mamaInput } from './fixtures.js';
import { factRequirements } from './prompt.js';
import { buildDeployment, extractFacts } from './step.js';

// Stage 4.8's one LLM call against the real provider, once on clinic and once on mama-crm, then the derived
// model and diagram. Run with `LIVE_LLM=1 pnpm vitest run src/steps/14-deployment/step.live.test.ts`.
// Every call is new (useCache: false). Artefacts go to out/live/14-deployment/<timestamp>/<case>/; summary.json
// there lists the facts per requirement, the findings, tokens and time.

const live = process.env.LIVE_LLM === '1';
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const dirOf = (name: string) => fileURLToPath(new URL(`../../../out/live/14-deployment/${stamp}/${name}`, import.meta.url));

async function runCase(name: string, input: DeploymentInput) {
  const dir = dirOf(name);
  const result = await extractFacts(input, { artefactDir: dir, useCache: false });
  const built = await buildDeployment(input, result.facts, [], { title: `${input.input.title} — deployment diagram` });
  writeFileSync(`${dir}/deployment.puml`, built.puml);
  if (built.svg) writeFileSync(`${dir}/deployment.svg`, built.svg);
  const shown = factRequirements(input).map((r) => r.id);
  const summary = {
    usage: result.usage,
    shown: shown.length,
    covered: shown.filter((id) => result.facts.some((f) => f.requirementId === id)).length,
    facts: result.facts.map((f) => `${f.id} ${f.requirementId} ${f.kind} → ${f.appliesTo} [${f.basis}] ${f.statement}`),
    callFindings: result.findings.map((f) => `${f.ruleId} ${f.severity} ${f.message}`),
    model: { environment: built.model.environment, nodes: built.model.nodes.map((n) => `${n.id} ${n.kind} ${n.name} ${n.factIds.join(',')}`), paths: built.model.paths.length },
    findings: built.findings.map((f) => `${f.ruleId} ${f.severity} ${f.message}`),
  };
  writeFileSync(`${dir}/summary.json`, JSON.stringify(summary, null, 2));
  console.log(name, JSON.stringify(summary, null, 2));
  return { result, built };
}

describe.skipIf(!live)('14-deployment live', { timeout: 600_000 }, () => {
  it('clinic: facts from R3, R4, R5 and the later question I7', async () => {
    const { result, built } = await runCase('clinic', clinicInput());
    expect(result.usage?.ok).toBe(true);
    expect(result.facts.some((f) => f.requirementId === 'R5' && f.kind === 'location')).toBe(true);
    expect(built.svg).toBeTruthy();
  });

  it('mama-crm: facts from the constraints and NFRs', async () => {
    const { result, built } = await runCase('mama-crm', mamaInput());
    expect(result.usage?.ok).toBe(true);
    expect(result.facts.some((f) => f.requirementId === 'CON-010' && f.kind === 'isolation')).toBe(true);
    expect(built.svg).toBeTruthy();
  });
});
