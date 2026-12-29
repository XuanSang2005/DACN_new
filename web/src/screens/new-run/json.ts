// Reading JSON whose shape nobody has checked yet: a file the user dropped, a text they pasted.

export type Json = Record<string, unknown>;

export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A value as it is quoted in a sentence, cut when it is long. */
export function quoted(value: unknown): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? String(value);
  const cut = text.length > 80 ? `${text.slice(0, 79)}…` : text;
  return typeof value === 'string' ? `“${cut}”` : cut;
}

/** A value as it is shown for the user to take over, whole. */
export const whole = (value: unknown): string => (typeof value === 'string' ? `“${value}”` : JSON.stringify(value) ?? String(value));

const plain = (name: string) => name.toLowerCase().replace(/[^a-z]/g, '');
/** The field of `fields` that a name means when it is only written another way (`acceptanceCriteria`); undefined when none. */
export const meant = (name: string, fields: readonly string[]): string | undefined => fields.find((f) => plain(f) === plain(name));

/** `object` with such names put right, each unless the right one is there too. */
export function named(object: Json, fields: readonly string[]): Json {
  const out: Json = {};
  for (const [name, value] of Object.entries(object)) {
    const field = meant(name, fields);
    out[field !== undefined && !(field in object) && !(field in out) ? field : name] = value;
  }
  return out;
}
