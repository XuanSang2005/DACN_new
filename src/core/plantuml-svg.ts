// The last touch on the SVG PlantUML wrote (8-render, 13-integration, 14-deployment). PlantUML has no setting for the weight and
// shape of its signs, so they are redrawn here as fine as the lines they sit on. Nothing moves, no text changes, and every element
// stays in its group: what reads the SVG (rules.ts of the steps, web/src/records/diagram/) finds the same boxes, lines and labels.

import { COLORS } from './plantuml-colors.js';

/** Radius of the ball and of the socket round it, in px. */
const BALL = 4.5;
const SOCKET = 8;

const n = (value: number) => String(Math.round(value * 1000) / 1000);

/**
 * PlantUML draws the socket as a quarter of a circle some way off the ball, both 1.5 px thick. Here it is half a circle that holds
 * the ball, open to the provider, and the line of the consumer ends at it.
 */
function assembly(link: string): string {
  return link.replace(
    /<path d="M([-\d.]+),([-\d.]+) A10,10 0 0 0 ([-\d.]+) ([-\d.]+)" fill="none" style="stroke:([^;"]+);stroke-width:1.5;"\/><ellipse cx="([-\d.]+)" cy="([-\d.]+)" rx="6" ry="6"[^>]*\/>/,
    (_, x1: string, y1: string, x2: string, y2: string, color: string, x: string, y: string) => {
      const [cx, cy] = [Number(x), Number(y)];
      // From the ball to the middle of PlantUML's arc: where the consumer is.
      const [dx, dy] = [(Number(x1) + Number(x2)) / 2 - cx, (Number(y1) + Number(y2)) / 2 - cy];
      const far = SOCKET / Math.hypot(dx, dy);
      const line = `style="stroke:${color};stroke-width:1;"`;
      return `<path d="M${n(cx - dy * far)},${n(cy + dx * far)} A${SOCKET},${SOCKET} 0 0 0 ${n(cx + dy * far)} ${n(cy - dx * far)}" fill="#FFF" ${line}/>` +
        `<ellipse cx="${x}" cy="${y}" rx="${BALL}" ry="${BALL}" fill="#FFF" ${line}/>`;
    },
  );
}

/** The open arrowhead of a UML dependency in place of a filled one. It goes behind the line: the web takes the first path of a link for its line. */
function arrowhead(link: string): string {
  const head = /<polygon points="([^"]*)" fill="([^"]*)"[^>]*\/>/.exec(link);
  if (!head) return link;
  const [tipX, tipY, aX, aY, notchX, notchY, bX, bY] = head[1]!.split(',');
  const open = `<path d="M${aX},${aY} L${tipX},${tipY} L${bX},${bY} M${notchX},${notchY} L${tipX},${tipY}" fill="none" style="stroke:${head[2]};stroke-width:1;stroke-linecap:round;stroke-linejoin:round;"/>`;
  return link.replace(head[0], '').replace(/<path\b[^>]*\/>/, (line) => line + open);
}

/** The SVG with fine signs. The component sign in the corner of a box steps back behind the name. */
export function fineSigns(svg: string): string {
  return svg
    .replace(/<g class="link"[^>]*>.*?<\/g>/gs, (link) => arrowhead(assembly(link)))
    .replace(/(<rect [^>]*(?:width="15" height="10"|width="4" height="2")[^>]*style="stroke:)[^;"]+/g, `$1${COLORS.rule}`);
}
