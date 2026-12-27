import type { Finding } from '../../contracts/finding.js';
import { type RenderOptions, runPlantUmlOnAll } from '../../core/plantuml.js';
import { renderFailed } from './rules.js';

export { graphvizAvailable, type RenderOptions } from '../../core/plantuml.js';

// puml → svg via the shared PlantUML runner; a failure becomes STEP8-RENDER-FAILED.

export interface Rendered {
  /** One per PlantUML text, in their order. Present only when PlantUML exited with code 0. */
  svgs?: string[];
  findings: Finding[];
}

/** Never throws: every failure becomes one STEP8-RENDER-FAILED finding. */
export async function renderSvgs(pumls: readonly string[], options: RenderOptions = {}): Promise<Rendered> {
  const { svgs, error } = await runPlantUmlOnAll(pumls, options);
  return svgs ? { svgs, findings: [] } : { findings: [renderFailed(error ?? 'PlantUML failed.')] };
}
