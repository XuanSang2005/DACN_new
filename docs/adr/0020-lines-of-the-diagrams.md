# ADR 0020: How the diagrams are drawn

Status: Accepted · Date: 2026-12-28 · Amends ADR 0005 (point 1, the mode on a line) and ADR 0007 (point 2, the deployment drawing)

## Context

PlantUML and Graphviz place the boxes well and the lines badly. With `linetype ortho` Graphviz gives each line the shortest way for itself and places no labels; with curves, every line to a node leads to one hidden point under its title. Measured on the drawings of 30 stored runs (three cases):

- **Component diagram.** On the ten `mama-crm` runs, with 17 to 40 lines each, 243 crossings, 8,178 px of lines less than 7 px beside another one, and 62 numbers with a line through them. A reader who saw only the pictures gave up on the largest one.
- **No setting helps.** Orders of the components, spacing, direction, curves and polylines were tried alone and combined. The best single one that keeps right angles still had 193 crossings and 48 numbers under a line.
- **Deployment diagram.** Lines bent, met and ran on top of each other, external systems stood on two sides, and "protocol not stated" was written on 64 of 84 paths.

## Decision

1. **The boxes stay where PlantUML puts them; `core/tidy-lines.ts` draws the lines** of the component, system and deployment diagrams on its SVG. A line takes, of all routes with up to three corners, the one that costs a reader least beside the other lines (`possible-routes.ts`, `line-routes.ts`). Then the lines move aside until they stand evenly between the boxes and each other (`line-spacing.ts`). Nothing is random: the same model gives the same drawing.
2. **The ball stands right in front of the component that provides the interface**, with the number beside it (`line-labels.ts`). Like an arrowhead it says by its place which way a dependency goes; in the middle of a line only the small arc around it did.
3. **Step 8 draws four arrangements of the components** (`ARRANGEMENTS` in `8-render/generate.ts`) with one start of Java and keeps the one that is easiest to read (`reading-cost.ts`). It leaves the first, the order of the model, only when another is better by three crossings, so the revisions of a model look alike.
4. **One size, one width.** All component boxes of a drawing are equal (`plantuml-box.ts`). The table is as wide as the drawing above it where its text has room; the drawing has to be measured first, so PlantUML then runs twice. Lines of text break by their real width in Arial (`text-width.ts`), not by a number of characters. Linux has no Arial, so PlantUML measures there with Liberation Sans, which has the same widths; with any other font the rules of the table end before its frame.
5. **Beside the number a line says only what is out of the ordinary**: `(?)`, and `async` on 14 of the 325 lines. The table has every mode. A shared component says how many use it and that lines are left out; the table has them.
6. **Only coordinates change.** Classes, ids, `data-*`, label texts and the first path of a link stay, because the checks of the steps and the web page find lines by them. An SVG the code does not understand is kept as PlantUML drew it.

## Consequences

- On the 30 component diagrams: crossings 244 → 123, lines side by side 8,565 px → 0, numbers under a line 67 → 0, numbers about as near to another line as to their own 110 → 3, lines within 15 px of a box they pass 5,483 px → 415 px, balls further than 40 px from their component 237 → 14 of 255. On the 60 system and deployment diagrams two crossings are left, which no route avoids.
- Step 8 takes 1 s for `clinic`, about 2 s for `biking2` and 3 to 7 s for `mama-crm`, where it took about 1 s.
- The exported `.puml`, drawn elsewhere, has the same boxes and texts but PlantUML's own lines.
- The code reads the form in which PlantUML 1.2026.10 writes its SVG. Tests with the real jar say when a new version writes another one.
- The largest diagram still has about 40 crossings. Only fewer lines would help, for example by leaving out more dependencies on shared components; that is a decision about what the diagram says, not about its lines.
