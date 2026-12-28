/**
 * The colours of every generated diagram: those of the web page around it (web/src/styles.css), so that a drawing and the page that
 * shows it are one picture, and what a colour means there it means here.
 */
export const COLORS = {
  /** Names, and what a requirement states. */
  ink: '#0E1A3A',
  /** Outlines, the titles of containers, labels on lines. */
  ink2: '#3D4A6B',
  /** Text that steps back. */
  muted: '#5C6887',
  /** The outline of a container and of what is not ours. */
  rule: '#8E9AB8',
  /** The finest lines, between the groups of a table. */
  hairline: '#D5DCE8',
  /** The sheet inside a container. */
  wash: '#F7F9FC',
  /** An external system. */
  external: '#EAEDF3',
  /** A component most others depend on. */
  shared: '#E1E9FB',
  /** What is derived and no requirement states. */
  inferred: '#8A8A8A',
  /** What waits for the Solution Architect. */
  wait: '#C2410C',
} as const;
