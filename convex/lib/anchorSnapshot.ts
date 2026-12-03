/**
 * The exact snapshot of a list that a Bitcoin anchor commits to (#281).
 *
 * The bytes must depend on the list's content and nothing else, so the same state always hashes the
 * same and any change to it changes the hash. Two bugs broke that before version 3:
 *   - `JSON.stringify(state, Object.keys(state).sort())` passes the top-level keys as an allow-list,
 *     which JSON.stringify applies at every depth: `list` serialized as `{}` and every item as `{}`,
 *     so the hash ignored the list's content entirely;
 *   - `anchoredAt: Date.now()` sat inside the snapshot, so re-hashing the same state never matched,
 *     and verification always reported the state as changed.
 * Version 3 serializes canonically (object keys sorted at every depth, arrays kept in order,
 * undefined members omitted) and keeps the time of anchoring out of the hashed bytes.
 */
import type { Doc } from "../_generated/dataModel";

export const SNAPSHOT_VERSION = 3;

/** JSON with object keys sorted at every depth; undefined members are omitted, arrays keep their order. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("a snapshot cannot hold a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const keys = Object.keys(value).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

type ListFields = Pick<Doc<"lists">, "_id" | "assetDid" | "name" | "ownerDid" | "createdAt">;
type ItemFields = Pick<Doc<"items">, "_id" | "name" | "checked" | "createdByDid" | "checkedByDid" | "createdAt" | "checkedAt" | "order" | "description" | "dueDate" | "priority">;

/** The canonical snapshot of a list and its items, items ordered by id. */
export function buildCanonicalState(list: ListFields, items: ItemFields[]): string {
  const sorted = [...items].sort((a, b) => a._id.toString().localeCompare(b._id.toString()));
  return canonicalJson({
    version: SNAPSHOT_VERSION,
    list: { id: list._id.toString(), assetDid: list.assetDid, name: list.name, ownerDid: list.ownerDid, createdAt: list.createdAt },
    items: sorted.map((item) => ({
      id: item._id.toString(), name: item.name, checked: item.checked, createdByDid: item.createdByDid, checkedByDid: item.checkedByDid,
      createdAt: item.createdAt, checkedAt: item.checkedAt, order: item.order, description: item.description, dueDate: item.dueDate, priority: item.priority,
    })),
  });
}

export { isSimulatedTxid } from "../../shared/anchorEvidence";

const byId = <T extends { _id: string }>(a: T, b: T) => a._id < b._id ? -1 : a._id > b._id ? 1 : 0;

type ActionReference = Pick<Doc<"actionRecords">, "_id" | "itemId" | "digest" | "signature" | "verificationMethod">;
type Assignment = Pick<Doc<"itemAssignees">, "itemId" | "assigneeDid">;

export function buildAnchorSnapshot({
  list, items, actionRecords, assignments, tags,
}: {
  list: Doc<"lists">;
  items: Doc<"items">[];
  actionRecords: ActionReference[];
  assignments: Assignment[];
  tags: Array<Pick<Doc<"tags">, "_id" | "name" | "color">>;
}): string {
  const assigneesByItem = new Map<string, string[]>();
  for (const { itemId, assigneeDid } of assignments) {
    const existing = assigneesByItem.get(itemId) ?? [];
    existing.push(assigneeDid);
    assigneesByItem.set(itemId, existing);
  }
  return canonicalJson({
    schema: "boop.bitcoin-snapshot",
    version: 4,
    list: {
      id: list._id, assetDid: list.assetDid, name: list.name, ownerDid: list.ownerDid,
      createdAt: list.createdAt, itemCategories: list.itemCategories, customAisles: list.customAisles,
    },
    items: [...items].sort(byId).map((item) => ({
      id: item._id, name: item.name, checked: item.checked, createdByDid: item.createdByDid,
      checkedByDid: item.checkedByDid, createdAt: item.createdAt, checkedAt: item.checkedAt,
      order: item.order, description: item.description, dueDate: item.dueDate, priority: item.priority,
      url: item.url, recurrence: item.recurrence, tags: item.tags ? [...item.tags].sort() : undefined,
      groceryAisle: item.groceryAisle, parentId: item.parentId, attachments: item.attachments,
      assignees: [...new Set([
        ...(item.assigneeDid ? [item.assigneeDid] : []),
        ...(assigneesByItem.get(item._id) ?? []),
      ])].sort(),
    })),
    tags: [...tags].sort(byId).map(({ _id, name, color }) => ({ id: _id, name, color })),
    actionRecords: [...actionRecords].sort(byId).map((record) => ({
      id: record._id, itemId: record.itemId, digest: record.digest,
      signature: record.signature, verificationMethod: record.verificationMethod,
    })),
  });
}

export function snapshotVersion(snapshot: string | undefined): number | null {
  if (!snapshot) return null;
  try {
    const parsed = JSON.parse(snapshot);
    if (typeof parsed?.list?.id !== "string" || !Array.isArray(parsed.items)) return null;
    if (parsed.version === 3) return 3;
    if (parsed.schema === "boop.bitcoin-snapshot" && parsed.version === 4 && Array.isArray(parsed.actionRecords)) return 4;
  } catch { /* Historical or unreadable bytes. */ }
  return null;
}

export async function snapshotHash(snapshot: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(snapshot));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function compareAnchorSnapshot(saved: string | undefined, anchoredHash: string, current: string | null) {
  const currentHash = current === null ? null : await snapshotHash(current);
  const integrity = !!saved && snapshotVersion(saved) !== null && await snapshotHash(saved) === anchoredHash;
  return { integrity, currentHash, anchoredHash, stateChanged: integrity && currentHash !== null ? currentHash !== anchoredHash : null };
}


export function inspectAnchorSnapshot(
  anchor: { stateSnapshot?: string; contentHash: string },
  data: Parameters<typeof buildAnchorSnapshot>[0],
) {
  const version = snapshotVersion(anchor.stateSnapshot);
  const current = version === 3 ? buildCanonicalState(data.list, data.items)
    : version === 4 ? buildAnchorSnapshot(data) : null;
  return compareAnchorSnapshot(anchor.stateSnapshot, anchor.contentHash, current);
}
