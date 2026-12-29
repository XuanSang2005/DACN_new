import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeArtefact } from '../core/artefacts.js';
import { StyleProfileRefused, styleProfile } from '../pipeline/style-profile.js';
import type { DecisionRecord } from '../steps/12-style/contract.js';
import { loadKnowledge } from '../steps/12-style/knowledge.js';
import { decide, recommendStyles } from '../steps/12-style/step.js';
import { openRunStore } from '../store/pg-run-store.js';
import { runOf } from '../store/run-store.js';

// pnpm style <quanta.json> [--distributed <reason>] [--review <answers.json>] [--decide <decision.json>] [--out <dir>]
// pnpm style --run <case>/<run id> [--groups <groups.json | JSON>] [--distributed ...] [--review ...] [--decide ...] [--out <dir>]
// Stage 4.6, architecture style selection, on a quantum profile: a hand-written file, or one built from a run
// and the quantum selection confirmed for it in stage 4.5 (pipeline/style-profile.ts; --groups gives the groups by
// hand when there is none yet). --distributed is the architect's reason to rank the distributed styles although there is
// one quantum (ADR 0021). Nothing goes to the run store: artefacts are
// written to out/style/<system id>/ (input.json, review.json, output.json, findings.json,
// decisions.json). Decisions are appended; earlier ones are kept, and each one's recommendation, with the
// input and review answers it came from, is kept in recommendations/<hash>.json.

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

function args(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) flags[a.slice(2)] = argv[++i] ?? '';
    else positional.push(a);
  }
  return { positional, flags };
}

const readJson = (path: string): unknown => JSON.parse(readFileSync(path, 'utf8'));
const USAGE = 'Usage: pnpm style <quanta.json> | --run <case>/<run id> [--groups <groups.json | JSON>] [--distributed <reason>] [--review <answers.json>] [--decide <decision.json>] [--out <dir>]';

/** The profile of a stored run; the groups come from the confirmed stage 4.5 selection unless --groups gives them. */
async function fromRun(ref: string, groupsArg: string | undefined): Promise<unknown> {
  const [caseName, runId] = ref.split('/');
  if (!caseName || !runId) throw new StyleProfileRefused(`--run takes <case>/<run id>, not "${ref}".`);
  const groups = groupsArg === undefined ? undefined : (existsSync(groupsArg) ? readJson(groupsArg) : JSON.parse(groupsArg)) as string[][];
  const store = await openRunStore();
  try {
    const profile = await styleProfile(runOf(store, caseName, runId), groups);
    console.log(`profile of ${caseName}/${runId}, quanta from ${profile.groupsFrom === 'given' ? '--groups (not stage 4.5)' : 'the confirmed stage 4.5 selection'}`);
    for (const note of profile.notes) console.log(`  note: ${note}`);
    return profile.input;
  } finally {
    await store.close();
  }
}

async function main(): Promise<number> {
  const { positional, flags } = args(process.argv.slice(2));
  const profilePath = positional[0];
  if (!profilePath && !flags.run) {
    console.error(USAGE);
    return 2;
  }
  let input: unknown;
  try {
    input = flags.run ? await fromRun(flags.run, flags.groups) : readJson(profilePath!);
  } catch (e) {
    if (!(e instanceof StyleProfileRefused)) throw e;
    console.error(`REFUSED: ${e.message}`);
    return 1;
  }
  if (flags.distributed !== undefined) input = { ...(input as object), distributed: { reason: flags.distributed } };
  const review = flags.review ? readJson(flags.review) : { answers: [] };
  const result = recommendStyles(input, loadKnowledge(), review);

  const systemId = (input as { system?: { id?: unknown } })?.system?.id;
  const outDir = resolve(flags.out ?? join(ROOT, 'out/style', typeof systemId === 'string' && /^[\w.-]+$/.test(systemId) ? systemId : 'unnamed'));
  writeArtefact(outDir, 'input.json', input);
  writeArtefact(outDir, 'review.json', review);
  writeArtefact(outDir, 'output.json', result.recommendation);
  const findings = [...result.findings];

  const rec = result.recommendation;
  if (flags.decide && rec) {
    const decisionsPath = join(outDir, 'decisions.json');
    const earlier = existsSync(decisionsPath) ? (readJson(decisionsPath) as DecisionRecord[]) : [];
    const decision = decide(rec, earlier, readJson(flags.decide), new Date());
    findings.push(...decision.findings);
    if (decision.ok) {
      // output.json and review.json are overwritten by the next run, so keep what this decision was made on,
      // under the hash the decision record points to. Written once; a later run with the same hash is the same content.
      writeArtefact(join(outDir, 'recommendations'), `${decision.record!.recommendationHash}.json`, { input, review, recommendation: rec });
      writeArtefact(outDir, 'decisions.json', decision.decisions);
    }
    console.log(decision.ok ? `decision ${decision.record!.id}: ${decision.record!.decision} ${decision.record!.l1 ?? ''}` : 'decision NOT recorded');
  }
  writeArtefact(outDir, 'findings.json', findings);

  if (!rec) {
    console.log('FAILED: nothing recommended');
  } else {
    console.log(`${rec.state} — ${rec.system.name || rec.system.id}`);
    if (rec.evidence) console.log('  the ranking is information, not a recommendation');
    if (rec.s1.notConsidered) console.log(`  not considered with one quantum: ${rec.s1.notConsidered.styles.join(', ')} (--distributed <reason> ranks them)`);
    for (const r of rec.l1) {
      console.log(`  L1 ${r.rank}. ${r.style.padEnd(18)} U_L1 ${r.uL1.toFixed(3)}  N ${r.n.toFixed(2)}  ${r.flags.join(' ')}`);
    }
    for (const b of rec.bundles) {
      console.log(`  ${b.id} ${b.l1.padEnd(16)} B ${b.b.toFixed(3)}  Q ${b.q?.toFixed(3) ?? '—'}  coherence ${b.coherence.toFixed(3)}  distinct L2 ${b.distinctL2}  ${b.flags.join(' ')}`);
      for (const c of b.quanta) {
        const best = c.best ? `${c.best.style} (Fit ${c.best.fit.toFixed(3)}, C ${c.best.c}, Final ${c.best.final.toFixed(3)})` : '—';
        console.log(`      ${c.quantumId.padEnd(8)} ${best}${c.forced ? ' [architect]' : ''}  ${c.flags.join(' ')}`);
      }
    }
    const required = rec.cards.filter((c) => c.required && !c.answered).length;
    console.log(`  review cards: ${rec.cards.length}, required and open: ${required}`);
    // Style combinations per level (ADR 0011).
    const show = (n: (typeof rec.combinations)[number]['root'], indent: string): void => {
      const c = n.chosen;
      const text = c ? `${c.styles.join(' + ').padEnd(34)} Final ${c.final.toFixed(3)}  fit ${c.fit.toFixed(3)}  cohesion ${c.cohesion.toFixed(2)}  cross ${c.cross.toFixed(2)}` : 'no combination';
      console.log(`${indent}L${n.level} ${n.scopeId.padEnd(10)} ${text}${n.stop ? `  [${n.stop}]` : ''}`);
      for (const child of n.children) show(child, indent + '  ');
    };
    for (const plan of rec.combinations) {
      console.log(`  ${plan.id} combination plan  B ${plan.b.toFixed(3)}`);
      show(plan.root, '      ');
    }
  }
  console.log(`${findings.length} findings → ${outDir}`);
  for (const f of findings.filter((x) => x.severity !== 'info')) console.log(`  [${f.severity}] ${f.ruleId} ${f.path}: ${f.message}`);
  return rec && !findings.some((f) => f.severity === 'blocking') ? 0 : 1;
}

process.exitCode = await main();
