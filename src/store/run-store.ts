// Where a run and everything it produced is kept (docs/adr/0002-runs-in-postgresql.md).
// A run is (case, run id) with its summary; an artefact keeps the path it would have had as a file
// under the run: '5-interactions/rev-1/output.json', 'model.json', 'diagram.svg', 'console.log'.
// So "the first artefact that went wrong" (README) is still named by a path.
// Two stores: PostgreSQL (pg-run-store.ts) for the pipeline and the server, and one in memory
// (memory-run-store.ts) for tests that do not need a database.

export type Artefact =
  | { path: string; kind: 'json'; value: unknown }
  /** Everything that is not one JSON document: SVG, PlantUML, .jsonl, console.log. */
  | { path: string; kind: 'text'; value: string };

export type Summary = Record<string, unknown>;

/** How many LLM replies a run stored, and how many of them were not asked for but taken from the cache (llm/cache.ts). */
export interface ReplyCount { stored: number; reused: number }

export interface RunStore {
  /**
   * Creates the run when it does not exist yet; never touches one that does. `ownerId`: the user
   * who started it from the UI (docs/adr/0004-accounts-and-per-user-data.md); a CLI run has none.
   */
  ensureRun(caseName: string, runId: string, ownerId?: string | null): Promise<void>;
  hasRun(caseName: string, runId: string): Promise<boolean>;
  /** Run ids of a case, the one started last first; with `ownerId`, only that user's. */
  listRuns(caseName: string, ownerId?: string): Promise<string[]>;
  /** The user who owns the run; null when it has no owner or does not exist. */
  runOwner(caseName: string, runId: string): Promise<string | null>;
  /** Gives every run without an owner to `ownerId` (`pnpm user claim`); returns how many. */
  claimUnownedRuns(ownerId: string): Promise<number>;
  /** Runs whose summary says `running`, in any case. */
  listRunning(): Promise<{ caseName: string; runId: string; summary: Summary }[]>;
  readSummary(caseName: string, runId: string): Promise<Summary | null>;
  writeSummary(caseName: string, runId: string, summary: Summary): Promise<void>;
  /** Writes or replaces artefacts, all or none. */
  write(caseName: string, runId: string, artefacts: Artefact[]): Promise<void>;
  read(caseName: string, runId: string, path: string): Promise<Artefact | null>;
  has(caseName: string, runId: string, path: string): Promise<boolean>;
  /** Artefacts whose path ends with `suffix`, ordered by path. */
  readEnding(caseName: string, runId: string, suffix: string): Promise<Artefact[]>;
  /** The LLM replies (`raw.json`) of steps 1-7, for each run of a case that has any; those of the later stages are left out. */
  countReplies(caseName: string): Promise<Map<string, ReplyCount>>;
  /** Adds to the end of a text artefact, creating it when needed. */
  appendText(caseName: string, runId: string, path: string, text: string): Promise<void>;
  close(): Promise<void>;
}

/** One run of a store: what the pipeline and the server read and write. */
export interface RunHandle {
  readonly caseName: string;
  readonly runId: string;
  ensure(): Promise<void>;
  exists(): Promise<boolean>;
  summary(): Promise<Summary | null>;
  writeSummary(summary: Summary): Promise<void>;
  /** The JSON artefact at `path`; `fallback` when it is not there. */
  json<T = any>(path: string, fallback?: T): Promise<T | null>;
  text(path: string): Promise<string | null>;
  /** An artefact as it is served: JSON text or the text itself. */
  raw(path: string): Promise<string | null>;
  has(path: string): Promise<boolean>;
  ending(suffix: string): Promise<Artefact[]>;
  write(artefacts: Artefact[]): Promise<void>;
  writeJson(path: string, value: unknown): Promise<void>;
  writeText(path: string, value: string): Promise<void>;
  appendText(path: string, text: string): Promise<void>;
}

export function runOf(store: RunStore, caseName: string, runId: string): RunHandle {
  const read = (path: string) => store.read(caseName, runId, path);
  return {
    caseName,
    runId,
    ensure: () => store.ensureRun(caseName, runId),
    exists: () => store.hasRun(caseName, runId),
    summary: () => store.readSummary(caseName, runId),
    writeSummary: (summary) => store.writeSummary(caseName, runId, summary),
    json: async (path, fallback) => {
      const a = await read(path);
      return a?.kind === 'json' ? (a.value as never) : fallback ?? null;
    },
    text: async (path) => {
      const a = await read(path);
      return a?.kind === 'text' ? a.value : null;
    },
    raw: async (path) => {
      const a = await read(path);
      return a === null ? null : a.kind === 'json' ? JSON.stringify(a.value, null, 2) + '\n' : a.value;
    },
    has: (path) => store.has(caseName, runId, path),
    ending: (suffix) => store.readEnding(caseName, runId, suffix),
    write: (artefacts) => store.write(caseName, runId, artefacts),
    writeJson: (path, value) => store.write(caseName, runId, [{ path, kind: 'json', value }]),
    writeText: (path, value) => store.write(caseName, runId, [{ path, kind: 'text', value }]),
    appendText: (path, text) => store.appendText(caseName, runId, path, text),
  };
}
