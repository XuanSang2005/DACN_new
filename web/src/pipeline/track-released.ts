import type { RunDetail } from '../api/types';
import { coverageShort, type CoverageView } from './coverage';
import { plural } from './format';
import type { StageMeta } from './stages';
import { revisionsOf, rowOf, statusOf, type StepStatus } from './status';
import { stepMeta, type StepKey } from './steps';
import type { Station, SubTone } from './track';
import { viewOfStep, type ViewId } from './views';

// Stations of the stages made of steps (4.2, 4.3): each step of the stage in focus, or one folded
// station for a stage out of focus. pipeline/track.ts puts them on the line.

interface Figure { sub: string; tone: SubTone }

const first = (summary: string | undefined) => summary?.split(',')[0]?.trim() ?? '';

/** The line under a step's name: what the step produced, or that it runs, waits or failed. */
function figure(detail: RunDetail, key: StepKey, totalReq: number | null, coverage: CoverageView | null): Figure {
  const status = statusOf(detail, key);
  if (status === 'running') return { sub: 'running', tone: 'accent' };
  if (status === 'failed') return { sub: 'failed', tone: 'bad' };

  if (key === '0-input') return { sub: totalReq === null ? first(rowOf(detail, key)?.summary) : `${totalReq} req`, tone: 'muted' };
  if (key === '1-clarify') {
    if (!rowOf(detail, key)) return { sub: '', tone: 'muted' };
    const asked = detail.issues.filter((i) => i.question !== null).length;
    return status === 'waiting' ? { sub: `${plural(asked, 'question')} · awaiting Solution Architect`, tone: 'wait' } : { sub: plural(asked, 'question'), tone: 'muted' };
  }
  if (key === '4-mapping' && status === 'done') {
    // A link is not coverage: the summary row's `15/15 mapped` counts links only.
    return { sub: coverage ? coverageShort(coverage) : first(rowOf(detail, key)?.summary).replace(/ mapped$/, ' linked'), tone: 'muted' };
  }
  if (key === '8-render') return { sub: '◆ Initial component', tone: 'muted' };
  if (key === '9-review') {
    if (status === 'waiting') return { sub: 'awaiting review', tone: 'wait' };
    const latest = detail.reviews.filter((r) => r.revision === detail.package?.revision).at(-1);
    if (!latest) return { sub: '', tone: 'muted' };
    return latest.decision === 'accept' ? { sub: 'accepted', tone: 'muted' } : { sub: 'rejected', tone: 'bad' };
  }
  if (stepMeta(key)!.loop) {
    const revs = revisionsOf(detail, key);
    const summary = revs.length ? rowOf(detail, key, revs.at(-1))?.summary : undefined;
    return { sub: first(summary).replace(/^-> /, '→ '), tone: 'muted' };
  }
  return { sub: first(rowOf(detail, key)?.summary), tone: 'muted' };
}

/** The stage a run has got to: 4.3 once anything after step 1 ran or the build phase started. */
export function runStage(detail: RunDetail | null): string {
  if (!detail) return '4.2';
  const beyondClarify = (detail.summary?.rows ?? []).some((r) => !['0-input', '1-clarify'].includes(r.step.split('@')[0]!));
  return detail.phase === 'build' || beyondClarify ? '4.3' : '4.2';
}

function stageStatus(detail: RunDetail | null, steps: StepKey[]): StepStatus {
  if (!detail) return 'idle';
  const all = steps.map((k) => statusOf(detail, k));
  for (const s of ['failed', 'running', 'waiting'] as const) if (all.includes(s)) return s;
  return all.every((s) => s === 'done') ? 'done' : 'idle';
}

/** A stage of steps that is not in focus: one station for all its steps. */
export function foldedStation(stage: StageMeta, detail: RunDetail | null): Station {
  const status = stageStatus(detail, stage.steps);
  const range = `${stepMeta(stage.steps[0]!)!.n}–${stepMeta(stage.steps.at(-1)!)!.n}`;
  const sub = status === 'done' ? `${range} · done`
    : status === 'running' ? 'running'
    : status === 'failed' ? 'failed'
    : status === 'waiting' ? (stage.sec === '4.2' ? 'awaiting Solution Architect' : 'awaiting review')
    : stage.diagram ? `◆ ${stage.diagram}` : `steps ${range}`;
  const subTone: SubTone = status === 'waiting' ? 'wait' : status === 'failed' ? 'bad' : status === 'running' ? 'accent' : 'muted';
  return { id: `stage-${stage.sec}`, view: foldedTarget(stage, detail), mark: stage.sec, shape: 'stage', name: stage.short, sub, subTone, status, selected: false };
}

/** Where a click on a folded stage goes: the screen of that stage that has most to show. */
function foldedTarget(stage: StageMeta, detail: RunDetail | null): ViewId {
  if (!detail) return 'new';
  if (stage.sec === '4.2') return rowOf(detail, '1-clarify') ? '1-clarify' : '0-input';
  if (detail.model) return 'result';
  const lastRun = [...stage.steps].reverse().find((k) => statusOf(detail, k) !== 'idle');
  return viewOfStep(lastRun ?? stage.steps[0]!);
}

/** A step of the stage in focus. Before a run exists, step 0 is the one being worked on. */
export function stepStation(key: StepKey, detail: RunDetail | null, view: ViewId, totalReq: number | null, coverage: CoverageView | null = null): Station {
  const meta = stepMeta(key)!;
  const target = viewOfStep(key);
  const base = { id: key, mark: String(meta.n), shape: 'step' as const, name: meta.short };
  if (!detail) {
    const sub = key !== '0-input' ? 'not run' : totalReq === null ? 'choose input' : `${totalReq} req`;
    return { ...base, view: 'new', sub, subTone: 'muted', status: 'idle', selected: key === '0-input' };
  }
  const fig = figure(detail, key, totalReq, coverage);
  // Steps 8 and 9 share the result screen; the diagram's station is the one marked. The model editor is part of the review.
  const selected = key === '9-review' ? view === 'edit-model' : target === view;
  return { ...base, view: target, sub: fig.sub, subTone: fig.tone, status: statusOf(detail, key), selected };
}
