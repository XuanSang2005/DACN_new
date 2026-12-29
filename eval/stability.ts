import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { databaseUrl } from '../src/store/pg-run-store.js';
import { runIdTime, type RunArtefacts } from './stability-metrics.js';
import { buildReport, parseArgs, selectRuns, toMarkdown, USAGE } from './stability-report.js';

// pnpm eval:stability <case> [--runs id1,id2,...] [--last N] [--since ISO] [--model name] [--include-replays] [--label name]
// Reads the stored runs of a case from PostgreSQL (no LLM call), prints a Markdown report of the
// step 1–8 metrics per run and across runs, and writes out/eval/stability/<ts>-<case>[-label]/summary.json.
// A replayed run (summary not `useCache: false`, or a raw.json with `cached: true`) is listed but left out of
// the across-run sections unless --include-replays.

const ROOT = new URL('../', import.meta.url);

const FIXED = {
  input: '0-input/input.json',
  clarify: '1-clarify/output.json',
  workflows: '2-workflows/output.json',
  components: '3-components/output.json',
  mapping: '4-mapping/output.json',
  model: 'model.json',
} as const;

async function load(client: pg.Client, caseName: string) {
  const runs = await client.query<{ run_id: string; summary: string | null; created_at: Date }>(
    'select run_id, summary::text as summary, created_at from runs where case_name = $1',
    [caseName],
  );
  const models = await client.query<{ run_id: string; models: string[] }>(
    `select run_id, array_agg(distinct json->'body'->>'model') filter (where json->'body'->>'model' is not null) as models
     from artefacts where case_name = $1 and right(path, 12) = 'request.json' and json is not null group by run_id`,
    [caseName],
  );
  const cached = await client.query<{ run_id: string; path: string }>(
    `select run_id, path from artefacts where case_name = $1 and path ~ '(^|/)raw\\.json$' and json->>'cached' = 'true'`,
    [caseName],
  );
  const modelsOf = new Map(models.rows.map((r) => [r.run_id, r.models ?? []]));
  return runs.rows.map((r) => {
    const summary = r.summary === null ? null : (JSON.parse(r.summary) as Record<string, any>);
    return {
      runId: r.run_id,
      summary,
      time: runIdTime(r.run_id) ?? (typeof summary?.startedAt === 'string' ? summary.startedAt : r.created_at.toISOString()),
      models: modelsOf.get(r.run_id) ?? [],
      useCache: typeof summary?.useCache === 'boolean' ? summary.useCache : null,
      phase: typeof summary?.phase === 'string' ? summary.phase : null,
      cachedRaw: cached.rows.filter((c) => c.run_id === r.run_id).map((c) => c.path).sort(),
    };
  });
}

async function artefactsOf(client: pg.Client, caseName: string, runIds: string[]) {
  const res = await client.query<{ run_id: string; path: string; json: string }>(
    `select run_id, path, json::text as json from artefacts
     where case_name = $1 and run_id = any($2) and json is not null and (path = any($3) or path ~ '^[0-8]-[^/]+/(.*/)?findings\\.json$')`,
    [caseName, runIds, Object.values(FIXED)],
  );
  const byRun = new Map<string, Map<string, unknown>>();
  for (const row of res.rows) {
    const m = byRun.get(row.run_id) ?? new Map<string, unknown>();
    m.set(row.path, JSON.parse(row.json));
    byRun.set(row.run_id, m);
  }
  return byRun;
}

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2));
  if (!options) {
    console.error(USAGE);
    return 2;
  }
  const client = new pg.Client({ connectionString: databaseUrl() });
  await client.connect();
  let runs: RunArtefacts[];
  try {
    const selected = selectRuns(await load(client, options.caseName), options);
    if (selected.length === 0) {
      console.error(`No stored run of case "${options.caseName}" matches.`);
      return 1;
    }
    const artefacts = await artefactsOf(client, options.caseName, selected.map((r) => r.runId));
    runs = selected.map((r) => {
      const a = artefacts.get(r.runId) ?? new Map<string, unknown>();
      const get = <T>(path: string) => (a.get(path) ?? null) as T;
      return {
        runId: r.runId,
        time: r.time,
        models: r.models,
        useCache: r.useCache,
        status: typeof r.summary?.status === 'string' ? r.summary.status : null,
        phase: r.phase,
        input: get(FIXED.input),
        clarify: get(FIXED.clarify),
        workflows: get(FIXED.workflows),
        components: get(FIXED.components),
        mapping: get(FIXED.mapping),
        model: get(FIXED.model),
        summary: r.summary,
        findings: [...a].filter(([p, v]) => p.endsWith('findings.json') && Array.isArray(v)).map(([path, v]) => ({ path, findings: v as never[] })).sort((x, y) => x.path.localeCompare(y.path)),
        cachedRaw: r.cachedRaw,
      };
    });
  } finally {
    await client.end();
  }

  const now = new Date();
  const report = buildReport(runs, options, now.toISOString());
  console.log(toMarkdown(report));
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const outDir = fileURLToPath(new URL(`out/eval/stability/${stamp}-${options.caseName}${options.label ? `-${options.label}` : ''}/`, ROOT));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(`${outDir}summary.json`, JSON.stringify(report, null, 2) + '\n');
  console.log(`${outDir}summary.json`);
  return 0;
}

process.exitCode = await main();
