import type { Finding } from '../../contracts/finding.js';
import { generate, type GenerateOptions, type Layout } from './generate.js';
import { graphvizAvailable, renderSvg } from './render.js';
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
 * Step 8: component model → PlantUML → SVG. No LLM. Does not mutate `rawModel`.
 * Invalid records are dropped with findings; the rest is drawn.
 */
export async function renderModel(rawModel: unknown, options: RenderModelOptions): Promise<RenderModelResult> {
  const layout = options.layout ?? (graphvizAvailable() ? 'dot' : 'smetana');
  const { puml, displayed, drawing, findings } = generate(rawModel, { ...options, layout });
  if (options.layout === undefined && layout === 'smetana' && puml !== '') findings.push(layoutFallback());
  if (findings.some((f) => f.severity === 'blocking')) return { ok: false, displayed, findings };

  const rendered = await renderSvg(puml);
  findings.push(...rendered.findings);
  if (rendered.svg === undefined) return { ok: false, puml, displayed, findings };

  findings.push(...checkRendered(rendered.svg, drawing));
  return { ok: true, puml, svg: rendered.svg, displayed, findings };
}
