// Test helpers of the steps that draw a diagram: what the PlantUML they write says, without how it looks.

/** The source without bold, small and coloured text and without the air around it. */
export const bare = (puml: string) => puml.replace(/<\$\w+>\\n|\\n<\$\w+>|<\/?(?:b|size|color|back)\b[^>]*>|<U\+00A0>/g, '');

/**
 * The rows of the legend (plantuml-legend.ts) as they read, cell by cell, without the rules between them. Notes are rows of two
 * cells, name and text, or of one.
 */
export function legendRows(puml: string): string[][] {
  const lines = puml.split('\n');
  const start = lines.indexOf('legend bottom');
  if (start < 0) return [];
  return lines.slice(start + 1, lines.indexOf('endlegend', start)).filter((l) => l.includes('|') && !l.includes('<$hair>'))
    .map((l) => l.slice(l.indexOf('|') + 1, -1).split('|').map((cell) => bare(cell).split('\\n').map((x) => x.trim()).filter(Boolean).join(' ')));
}
