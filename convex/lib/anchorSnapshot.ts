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

/** SHA-256 of a string as lowercase hex (Web Crypto: available in Convex, browsers and bun). */
export async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The anchor hash of a list and its items: SHA-256 of the version-3 canonical snapshot. */
export async function hashCanonicalState(list: ListFields, items: ItemFields[]): Promise<string> {
  return sha256Hex(buildCanonicalState(list, items));
}

const REAL_TXID = /^[0-9a-f]{64}$/;

/** A txid written by the SIMULATE_BITCOIN_ANCHOR demo path: never a Bitcoin transaction. */
export function isSimulatedTxid(txid: string | undefined | null): boolean {
  return !!txid && !REAL_TXID.test(txid);
}

/**
 * The snapshot version an anchor was hashed with, read from its stored snapshot.
 * Returns null when there is no snapshot or it does not parse.
 */
export function snapshotVersion(stateSnapshot: string | undefined | null): number | null {
  if (!stateSnapshot) return null;
  try {
    const parsed: unknown = JSON.parse(stateSnapshot);
    const version = (parsed as { version?: unknown } | null)?.version;
    return typeof version === "number" ? version : null;
  } catch {
    return null;
  }
}

type AnchorFields = { status: string; txid?: string | null; contentHash: string; stateSnapshot?: string | null };

export type AnchorVerdict = { valid: boolean; simulated: boolean; legacy: boolean; stateChanged: boolean };

/**
 * How verification reports an anchor against the list's current hash.
 *   - `simulated`: the txid came from SIMULATE_BITCOIN_ANCHOR. Such an anchor is never `valid`.
 *   - `legacy`: hashed before snapshot version 3 (or with no readable snapshot). Those bytes held no
 *     list content, so the hash cannot vouch for the list: never `valid`, and `stateChanged` is true.
 *   - `valid`: inscribed or confirmed, with a real 64-hex txid, current snapshot format.
 * `valid` says the anchor itself is genuine; `stateChanged` says whether the list moved on since.
 */
export function anchorVerdict(anchor: AnchorFields, currentHash: string): AnchorVerdict {
  const simulated = isSimulatedTxid(anchor.txid);
  const legacy = snapshotVersion(anchor.stateSnapshot) !== SNAPSHOT_VERSION;
  const onChain = (anchor.status === "inscribed" || anchor.status === "confirmed") && !!anchor.txid && REAL_TXID.test(anchor.txid);
  return {
    valid: onChain && !simulated && !legacy,
    simulated,
    legacy,
    stateChanged: legacy || currentHash !== anchor.contentHash,
  };
}
