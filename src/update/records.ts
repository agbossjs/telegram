/** A JSON object read from the wire: its fields are unknown until each is checked. */
export const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` when it is a safe integer. */
export const integerOf = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) ? value : undefined;

/** `value` when it is a text. */
export const textOf = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;
