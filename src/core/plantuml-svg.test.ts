import { describe, expect, it } from 'vitest';
import { PLANTUML_SKIN, runPlantUml } from './plantuml.js';
import { fineSigns } from './plantuml-svg.js';

const LINE = '<path d="M97,107 C97,126 97,150 97,167" style="stroke:#888;stroke-width:1;" fill="none" id="n1-n2"/>';
const group = (body: string) => `<g class="link" data-entity-1="ent0002" data-entity-2="ent0003" id="lnk5">${body}</g>`;

describe('fineSigns', () => {
  it('draws the socket as half a circle on the side of the consumer and the ball inside it, in the colour of the line', () => {
    // PlantUML: the arc above the ball, so the consumer is above it.
    const svg = fineSigns(group(`${LINE}<path d="M104.071,131.12 A10,10 0 0 0 89.929 131.12" fill="none" style="stroke:#888;stroke-width:1.5;"/><ellipse cx="97" cy="138.191" rx="6" ry="6" fill="#FFF" style="stroke:#888;stroke-width:1.5;"/>`));
    // From the right of the ball over the top (sweep 0 is against the clock) to the left of it.
    expect(svg).toContain('<path d="M105,138.191 A8,8 0 0 0 89 138.191" fill="#FFF" style="stroke:#888;stroke-width:1;"/>');
    expect(svg).toContain('<ellipse cx="97" cy="138.191" rx="4.5" ry="4.5" fill="#FFF" style="stroke:#888;stroke-width:1;"/>');
    expect(svg).toContain(LINE);
  });

  it('opens the arrowhead and puts it behind the line, which stays the first path of the link', () => {
    const head = '<polygon points="237,502,241,493,237,497,233,493,237,502" fill="#333" style="stroke:#333;stroke-width:1;"/>';
    const open = '<path d="M241,493 L237,502 L233,493 M237,497 L237,502" fill="none" style="stroke:#333;stroke-width:1;stroke-linecap:round;stroke-linejoin:round;"/>';
    expect(fineSigns(group(`${LINE}${head}`))).toBe(group(`${LINE}${open}`));
    // smetana writes the head before the line.
    expect(fineSigns(group(`${head}${LINE}`))).toBe(group(`${LINE}${open}`));
  });

  it('leaves the boxes, the labels and the shapes of nodes alone', () => {
    const node = '<g class="entity" id="ent0001"><polygon points="16,16,26,6,115,6,115,42,105,52,16,52,16,16" fill="#FFF" style="stroke:#3D4A6B;stroke-width:0.75;"/><text x="1" y="2">Host</text></g>';
    expect(fineSigns(node)).toBe(node);
  });

  it('finds every sign in what this version of PlantUML draws', async () => {
    const { svg = '', error } = await runPlantUml(['@startuml', 'skinparam componentStyle uml2', ...PLANTUML_SKIN, 'component "A" as a', 'component "B" as b', 'component "C" as c <<external>>', 'a -(0- b : 1', 'b --> c <<use>> : 2', '@enduml'].join('\n'));
    expect(error).toBeUndefined();
    expect(svg).not.toMatch(/stroke-width:1\.5|A10,10|<polygon/);
    expect(svg.match(/A8,8/g)).toHaveLength(1);
    expect(svg).toContain('stroke-dasharray:4,3');
    // The icon of all three components, in its lighter colour: a plate and two lugs each.
    expect(svg.match(/<rect [^>]*(?:width="15" height="10"|width="4" height="2")[^>]*stroke:#8E9AB8/g)).toHaveLength(9);
    expect(svg).toContain('fill="#EAEDF3"');
  }, 30_000);
});
