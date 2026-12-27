import type { Finding } from '../../contracts/finding.js';
import { drawingWidth, readingCost, tidyLines } from '../../core/tidy-lines.js';
import { ARRANGEMENTS, generate, type GenerateOptions, type Layout } from './generate.js';
import { graphvizAvailable, renderSvgs } from './render.js';
import { checkRendered, layoutFallback, type Displayed } from './rules.js';

export interface RenderModelOptions {
  title: string;
  /** Default: 'dot' when Graphviz is installed, else 'smetana' with an info finding. */
  layout?: Layout;
  openQuestions?: GenerateOptions['openQuestions'];
  revision?: GenerateOptions['revision'];
}

export interface RenderModelResult {
  /** False when a blocking finding exists (no components, or PlantUML failed). */
  ok: boolean;
  /** Present whenever there was something to draw, even if PlantUML then failed. */
  puml?: string;
  svg?: string;
  /** Ids actually declared in the puml, in model order. */
  displayed: Displayed;
  findings: Finding[];
}

/**
 * How much easier to read, in crossings (`readingCost`), another arrangement must be to take the place of the first one: the
 * revisions of a model should look alike, and most models are drawn as well by the first.
 */
const CLEARLY_BETTER = 3;

/**
 * Step 8: component model → PlantUML → SVG. No LLM. Does not mutate `rawModel`.
 * Invalid records are dropped with findings; the rest is drawn, in the arrangement that is easiest to read.
 */
export async function renderModel(rawModel: unknown, options: RenderModelOptions): Promise<RenderModelResult> {
  const layout = options.layout ?? (graphvizAvailable() ? 'dot' : 'smetana');
  const { puml: first, displayed, drawing, findings } = generate(rawModel, { ...options, layout });
  if (options.layout === undefined && layout === 'smetana' && first !== '') findings.push(layoutFallback());
  if (findings.some((f) => f.severity === 'blocking')) return { ok: false, displayed, findings };

  // The arrangements were measured with dot; smetana draws the first one.
  const arrangements = layout === 'dot' ? ARRANGEMENTS : ARRANGEMENTS.slice(0, 1);
  const sources = arrangements.map((arrangement) => generate(rawModel, { ...options, layout, arrangement }).puml);
  const all = await renderSvgs(sources);
  if (all.svgs === undefined) return { ok: false, puml: first, displayed, findings: [...findings, ...all.findings] };
  const drawings = all.svgs.map((raw, i) => {
    const svg = tidyLines(raw);
    return { arrangement: arrangements[i]!, source: sources[i]!, svg, cost: readingCost(svg) };
  });
  const easiest = drawings.reduce((best, d) => (d.cost < best.cost ? d : best));
  const kept = easiest.cost < drawings[0]!.cost - CLEARLY_BETTER ? easiest : drawings[0]!;

  // Now that the width of the drawing is known, its table can be as wide. Under a small drawing it stays as it is.
  const { puml } = generate(rawModel, { ...options, layout, arrangement: kept.arrangement, tableWidth: drawingWidth(kept.svg) });
  const done = (svg: string): RenderModelResult => ({ ok: true, puml, svg, displayed, findings: [...findings, ...checkRendered(svg, drawing)] });
  if (puml === kept.source) return done(kept.svg);
  const whole = await renderSvgs([puml]);
  return whole.svgs ? done(tidyLines(whole.svgs[0]!)) : { ok: false, puml, displayed, findings: [...findings, ...whole.findings] };
}
