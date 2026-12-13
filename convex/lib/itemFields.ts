/** Limits for item fields written through the agent API (POST /api/items/add and /update). */

/** addItem's own cap (the quick-entry form). */
export const ADD_DESCRIPTION_MAX = 2000;
/** Same as updateItem, the app's full editor, so an agent can rewrite anything the app can hold. */
export const EDIT_DESCRIPTION_MAX = 50000;
export const NAME_MAX = 500;
export const URL_MAX = 2000;

/** 2000-01-01T00:00:00Z. Earlier values are almost always seconds sent as milliseconds. */
export const DUE_DATE_MIN = 946684800000;
/** 9999-12-31T23:59:59.999Z, so the app can always format the date. */
export const DUE_DATE_MAX = 253402300799999;

export function isValidDueDate(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= DUE_DATE_MIN && value <= DUE_DATE_MAX;
}

/** Only http(s) links: the field is rendered as a link in the app. */
export function isWebUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

/** A precondition failed: the item changed since the caller last read it. */
export const CONFLICT = { kind: "conflict", message: "Item has changed" } as const;

export function isConflictError(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("data" in error)) return false;
  const data = (error as { data: unknown }).data;
  return !!data && typeof data === "object" && "kind" in data && data.kind === "conflict";
}
