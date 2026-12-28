import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { COLORS } from './plantuml-colors.js';
import { LEGEND_SKIN } from './plantuml-legend.js';
import { fineSigns } from './plantuml-svg.js';

// puml → svg through tools/plantuml.jar, shared by the steps that draw a diagram (8-render, 13-integration, 14-deployment).
// Leaves the process; each step wraps the result into its own finding.

const DEFAULT_JAR = fileURLToPath(new URL('../../tools/plantuml.jar', import.meta.url));
const DEFAULT_TIMEOUT_MS = 60_000;

/** The font of every diagram, the one `text-width.ts` knows the widths of. */
const FONT = 'Arial';
/** Linux seldom has it. Liberation Sans has the same widths, so there PlantUML measures with that one; the SVG names Arial all the same. */
const MEASURED_WITH = process.platform === 'linux' ? 'Liberation Sans' : FONT;

export interface RenderOptions {
  jarPath?: string;
  timeoutMs?: number;
  /** The font PlantUML measures with, one with the widths of Arial. */
  font?: string;
}

export interface PlantUmlResult {
  /** Present only when PlantUML exited with code 0. */
  svg?: string;
  /** Why it failed, in one sentence; absent on success. The calling step turns it into its own finding. */
  error?: string;
}
/** The drawings of several diagrams, in the order given. */
export interface PlantUmlResults extends Omit<PlantUmlResult, 'svg'> { svgs?: string[] }

/**
 * One look for every generated diagram: white boxes with a fine dark outline on the pale sheet of their container, external systems
 * grey, and a white legend in a fine frame. The font has a name, so that PlantUML measures the text with the font the SVG then asks
 * for: with its default, sans-serif, a browser shows another one and stretches it to the measured width. Colours that carry meaning
 * (the basis of a relationship, an unknown mode) are set per arrow and override this. The classes at the end are stereotypes:
 * `<<external>>`, `<<node.external_node>>`, `<<shared>>`, and `<<use>>` on an arrow (`-->`) for finer dashes than `..>` has.
 */
export const PLANTUML_SKIN: readonly string[] = [
  `skinparam defaultFontName ${FONT}`,
  '<style>',
  'document {', '  title {', `    FontColor ${COLORS.ink}`, '  }', '}',
  'componentDiagram {',
  '  component, node, artifact, database, package, frame, rectangle {', '    LineThickness 0.75', `    FontColor ${COLORS.ink}`, '    FontSize 13', '  }',
  '  component, node {', '    BackgroundColor #FFFFFF', `    LineColor ${COLORS.ink2}`, '  }',
  '  artifact, database, package, frame, rectangle {', `    BackgroundColor ${COLORS.wash}`, `    LineColor ${COLORS.rule}`, '  }',
  '  package, frame, rectangle {', '    title {', '      FontSize 13', '      FontStyle bold', `      FontColor ${COLORS.ink2}`, '    }', '  }',
  '  arrow {', `    LineColor ${COLORS.ink}`, `    FontColor ${COLORS.ink2}`, '    FontSize 12', '  }',
  '}',
  '.external, .nodeexternalnode {', `  BackgroundColor ${COLORS.external}`, `  LineColor ${COLORS.rule}`, '}',
  '.shared {', `  BackgroundColor ${COLORS.shared}`, '}',
  '.use {', '  LineStyle 4-3', '}',
  '</style>',
  ...LEGEND_SKIN,
];

/**
 * Makes arbitrary text safe inside a quoted name or an arrow label. Letters,
 * digits, spaces, a few plain punctuation marks (the middle dot included) and the guillemets of a mode mark stay; every other character
 * (quotes, <, >, creole markers, backslash, !, $, %, braces, ...) becomes
 * `<U+XXXX>`, which PlantUML prints literally without interpreting it.
 */
export function escapeText(text: string): string {
  let out = '';
  const chars = [...text];
  chars.forEach((ch, i) => {
    const plain =
      /[\p{L}\p{M}\p{N} .,()?'&:;+«»·]/u.test(ch) ||
      // A lone hyphen or slash is plain text; `--` and `//` are creole markers.
      ((ch === '-' || ch === '/') && chars[i - 1] !== ch && chars[i + 1] !== ch);
    out += plain ? ch : `<U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}>`;
  });
  return out;
}

/** An SVG of PlantUML as we keep it. */
function finished(svg: string, font: string): string {
  // What holds the legend open (plantuml-legend.ts), the transparent spacers and the spaces beside its texts, is not needed once it is laid out.
  return fineSigns(svg.replace(/<image\b[^>]*\/>|<text\b[^>]*>\s*<\/text>/g, '').replaceAll(`font-family="${font}"`, `font-family="${FONT}"`));
}

/** Runs plantuml.jar on one diagram. Never throws: every failure is one `error` sentence. */
export async function runPlantUml(puml: string, options: RenderOptions = {}): Promise<PlantUmlResult> {
  const { svgs, error } = await runPlantUmlOnAll([puml], options);
  return svgs ? { svg: svgs[0] } : { error };
}

/** The same on several diagrams with one start of Java, which takes most of the time. When one of them fails, all do. */
export function runPlantUmlOnAll(pumls: readonly string[], options: RenderOptions = {}): Promise<PlantUmlResults> {
  const jar = options.jarPath ?? DEFAULT_JAR;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const font = options.font ?? MEASURED_WITH;
  const failed = (message: string): PlantUmlResults => ({ error: message });

  if (!existsSync(jar)) {
    return Promise.resolve(failed(`PlantUML jar not found at ${jar}; see README.md for where to download it.`));
  }

  return new Promise((resolve) => {
    const child = spawn('java', ['-Djava.awt.headless=true', '-jar', jar, '-charset', 'UTF-8', '-tsvg', '-pipe'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let settled = false;
    const settle = (result: PlantUmlResults) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      settle(failed(`PlantUML did not finish within ${timeoutMs / 1000} seconds and was stopped.`));
    }, timeoutMs);

    child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', (error) => settle(failed(`Could not start java to run PlantUML: ${error.message}.`)));
    child.on('close', (code) => {
      if (code === 0) {
        const svgs = Buffer.concat(stdout).toString('utf8').match(/<svg\b.*?<\/svg>/gs) ?? [];
        settle(svgs.length === pumls.length ? { svgs: svgs.map((svg) => finished(svg, font)) } : failed(`PlantUML wrote ${svgs.length} drawings for ${pumls.length} diagrams.`));
        return;
      }
      const detail = Buffer.concat(stderr)
        .toString('utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .join(' | ');
      settle(failed(`PlantUML failed with exit code ${String(code)}: ${detail || 'no message on stderr'}.`));
    });
    // PlantUML may exit before reading all of stdin; the close handler reports that.
    child.stdin.on('error', () => {});
    child.stdin.end(pumls.join('\n').replaceAll(`defaultFontName ${FONT}`, `defaultFontName ${font}`), 'utf8');
  });
}

let graphviz: boolean | undefined;

/** True when Graphviz `dot` runs, so PlantUML can use its default engine (orthogonal lines, ball-and-socket). Checked once. */
export function graphvizAvailable(): boolean {
  graphviz ??= spawnSync('dot', ['-V'], { stdio: 'ignore' }).status === 0;
  return graphviz;
}
