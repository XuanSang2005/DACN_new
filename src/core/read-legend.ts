/**
 * Test helper of the steps that draw a diagram: the rows of its legend (plantuml-legend.ts) as they read, cell by cell, without the
 * rules between them. Notes are rows of two cells, name and text, or of one.
 */
export function legendRows(puml: string): string[][] {
  const lines = puml.split('\n');
  const start = lines.findIndex((l) => /^legend (?:bottom|right)$/.test(l));
  if (start < 0) return [];
  return lines.slice(start + 1, lines.indexOf('endlegend', start)).filter((l) => l.includes('|') && !l.includes('<$hair>'))
    .map((l) => l.slice(l.indexOf('|') + 1, -1).split('|').map((cell) => cell.replace(/<\$\w+>|<\/?(?:b|back|color)(?::[^>]*)?>|<U\+00A0>/g, '')
      .split('\\n').map((x) => x.trim()).filter(Boolean).join(' ')));
}
