import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LEGEND_SKIN } from './plantuml-legend.js';

// puml → svg through tools/plantuml.jar, shared by the steps that draw a diagram (8-render, 13-integration, 14-deployment).
// Leaves the process; each step wraps the result into its own finding.

const DEFAULT_JAR = fileURLToPath(new URL('../../tools/plantuml.jar', import.meta.url));
const DEFAULT_TIMEOUT_MS = 60_000;

export interface RenderOptions {
  jarPath?: string;
  timeoutMs?: number;
}

export interface PlantUmlResult {
  /** Present only when PlantUML exited with code 0. */
  svg?: string;
  /** Why it failed, in one sentence; absent on success. The calling step turns it into its own finding. */
  error?: string;
}

/**
 * One look for every generated diagram: light boxes with a dark outline and a white legend in a fine frame. The font
 * has a name, so that PlantUML measures the text with the font the SVG then asks for: with its default, sans-serif, a
 * browser shows another one and stretches it to the measured width. Colours that carry meaning (the basis of a
 * relationship, an unknown mode) are set per arrow and override this.
 */
export const PLANTUML_SKIN: readonly string[] = [
  'skinparam defaultFontName Arial',
  'skinparam ArrowColor #333333',
  'skinparam ArrowFontColor #333333',
  'skinparam componentBackgroundColor #F7FAFD',
  'skinparam componentBorderColor #2F4F6F',
  'skinparam nodeBackgroundColor #F7FAFD',
  'skinparam nodeBorderColor #2F4F6F',
  'skinparam artifactBackgroundColor #FFFFFF',
  'skinparam artifactBorderColor #2F4F6F',
  'skinparam databaseBackgroundColor #EEF1F4',
  'skinparam databaseBorderColor #2F4F6F',
  'skinparam packageBorderColor #8A97A6',
  'skinparam frameBorderColor #8A97A6',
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

/**
 * A label PlantUML can print on several lines, joined with PlantUML's `\n`. A joined name (`A + B + C`,
 * the name of a quantum) puts each part on its own line; any part or plain text longer than `width`
 * characters is wrapped on words, and a single longer word keeps its own line. Without this one
 * joined name makes a box as wide as the whole diagram.
 */
export function wrapLabel(text: string, width = 30): string {
  const words = (part: string): string[] => {
    const lines: string[] = [];
    let line = '';
    for (const word of part.split(' ').filter(Boolean)) {
      if (line !== '' && line.length + 1 + word.length > width) {
        lines.push(line);
        line = word;
      } else {
        line = line === '' ? word : `${line} ${word}`;
      }
    }
    if (line !== '') lines.push(line);
    return lines;
  };
  const parts = text.replace(/\s+/g, ' ').trim().split(' + ');
  return parts.flatMap((part, i) => words(i < parts.length - 1 ? `${part} +` : part)).join('\\n');
}

/** Runs plantuml.jar on one diagram. Never throws: every failure is one `error` sentence. */
export function runPlantUml(puml: string, options: RenderOptions = {}): Promise<PlantUmlResult> {
  const jar = options.jarPath ?? DEFAULT_JAR;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const failed = (message: string): PlantUmlResult => ({ error: message });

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
    const settle = (result: PlantUmlResult) => {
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
        // What holds the legend open (plantuml-legend.ts), the transparent spacers and the spaces beside its texts, is not needed once it is laid out.
        settle({ svg: Buffer.concat(stdout).toString('utf8').replace(/<image\b[^>]*\/>|<text\b[^>]*>\s*<\/text>/g, '') });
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
    child.stdin.end(puml, 'utf8');
  });
}

let graphviz: boolean | undefined;

/** True when Graphviz `dot` runs, so PlantUML can use its default engine (orthogonal lines, ball-and-socket). Checked once. */
export function graphvizAvailable(): boolean {
  graphviz ??= spawnSync('dot', ['-V'], { stdio: 'ignore' }).status === 0;
  return graphviz;
}
