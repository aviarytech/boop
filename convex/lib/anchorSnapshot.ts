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
 * undefined members omitted), keeps the time of anchoring out of the hashed bytes, and covers every
 * content field of the list and its items (see `buildCanonicalState`).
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
  const keys = Object.keys(value).filter((k) => (value as Record<string, unknown>)[k] !== undefined).sort(compareCodePoints);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
}

type ListFields = Pick<Doc<"lists">, "_id" | "assetDid" | "name" | "ownerDid" | "createdAt" | "kind" | "categoryId" | "noteSummary" | "customAisles" | "itemCategories">;
type ItemFields = Pick<
  Doc<"items">,
  | "_id" | "name" | "checked" | "createdByDid" | "checkedByDid" | "createdAt" | "checkedAt" | "order" | "description" | "dueDate" | "priority"
  | "url" | "parentId" | "attachments" | "recurrence" | "tags" | "assigneeDid" | "groceryAisle"
>;
/** One row of `itemAssignees`: the authoritative record of who an item is assigned to. */
type AssigneeRow = { itemId: string | { toString(): string }; assigneeDid: string };

/** Plain code-point order: never locale-dependent, never case-folded. */
export function compareCodePoints(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = x[i].codePointAt(0)! - y[i].codePointAt(0)!;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

const sortedUnique = (values: Iterable<string>) => [...new Set(values)].sort(compareCodePoints);

/**
 * The canonical snapshot of a list and its items, items ordered by id.
 * `assignees` are the list's `itemAssignees` rows; an item with none falls back to its legacy `assigneeDid`.
 * `noteBodySha256` is the SHA-256 of the list's `noteBodies` text (note lists); the body itself is
 * kept out of the snapshot so its size does not grow with the note.
 * Every field a person can change on the list or an item is hashed, except the view preference
 * `itemViewMode`, bookkeeping (`updatedAt`, `noteSummary.updatedAt`, `assignmentsVersion`, `templateSource`,
 * `creationKey`) and proofs (`vcProof(s)`).
 */
export function buildCanonicalState(list: ListFields, items: ItemFields[], assignees: AssigneeRow[] = [], noteBodySha256?: string): string {
  const assigneesByItem = new Map<string, string[]>();
  for (const row of assignees) {
    const id = row.itemId.toString();
    assigneesByItem.set(id, [...(assigneesByItem.get(id) ?? []), row.assigneeDid]);
  }
  const entries = items.map((item) => {
    const id = item._id.toString();
    const dids = assigneesByItem.get(id) ?? (item.assigneeDid ? [item.assigneeDid] : []);
    return {
      id, name: item.name, checked: item.checked, createdByDid: item.createdByDid, checkedByDid: item.checkedByDid,
      createdAt: item.createdAt, checkedAt: item.checkedAt, order: item.order, description: item.description, dueDate: item.dueDate, priority: item.priority,
      url: item.url,
      parentId: item.parentId?.toString(),
      // Attachment order is what the person sees, so it is kept; each one's sha256 is part of it.
      attachments: item.attachments?.map((a) => (typeof a === "string" ? { storageId: a } : { key: a.key, contentType: a.contentType, size: a.size, sha256: a.sha256 })),
      recurrence: item.recurrence,
      tags: item.tags ? sortedUnique(item.tags.map((t) => t.toString())) : undefined,
      assignees: dids.length ? sortedUnique(dids) : undefined,
      groceryAisle: item.groceryAisle,
    };
  });
  // Ordered by id; entries sharing an id are ordered by their own bytes, so input order never matters.
  const keyed = entries.map((e) => ({ e, bytes: canonicalJson(e) }));
  keyed.sort((a, b) => compareCodePoints(a.e.id, b.e.id) || compareCodePoints(a.bytes, b.bytes));
  return canonicalJson({
    version: SNAPSHOT_VERSION,
    list: {
      id: list._id.toString(), assetDid: list.assetDid, name: list.name, ownerDid: list.ownerDid, createdAt: list.createdAt,
      kind: list.kind, categoryId: list.categoryId?.toString(),
      // Not `noteSummary.updatedAt`: every save bumps it, even one that leaves the text as it was.
      noteSummary: list.noteSummary ? { excerpt: list.noteSummary.excerpt, wordCount: list.noteSummary.wordCount } : undefined,
      customAisles: list.customAisles, itemCategories: list.itemCategories,
      noteBodySha256,
    },
    items: keyed.map((k) => k.e),
  });
}

/** SHA-256 of a string as lowercase hex (Web Crypto: available in Convex, browsers and bun). */
export async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(data));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The anchor hash of a list and its items: SHA-256 of the version-3 canonical snapshot. */
export async function hashCanonicalState(list: ListFields, items: ItemFields[], assignees: AssigneeRow[] = [], noteBody?: string | null): Promise<string> {
  return sha256Hex(buildCanonicalState(list, items, assignees, await noteBodyHash(noteBody)));
}

/** SHA-256 of a note list's body text; undefined when the list has no body row. */
export async function noteBodyHash(noteBody: string | undefined | null): Promise<string | undefined> {
  return noteBody == null ? undefined : sha256Hex(noteBody);
}

const REAL_TXID = /^[0-9a-f]{64}$/;

/** A txid in lowercase hex if it is 64 hex digits in any case, else null. */
export function realTxid(txid: string | undefined | null): string | null {
  const lower = txid?.toLowerCase();
  return lower && REAL_TXID.test(lower) ? lower : null;
}

/** A txid written by the SIMULATE_BITCOIN_ANCHOR demo path: never a Bitcoin transaction. */
export function isSimulatedTxid(txid: string | undefined | null): boolean {
  return !!txid && realTxid(txid) === null;
}

/** The mempool.space page for an anchor's transaction on its own network; null when there is none to show. */
export function anchorExplorerUrl(anchor: { txid?: string | null; network?: string | null }): string | null {
  const txid = realTxid(anchor.txid);
  if (!txid) return null;
  // Anchoring has only ever written signet; a row without a network predates the field and is signet too.
  const network = anchor.network ?? "signet";
  if (network === "mainnet") return `https://mempool.space/tx/${txid}`;
  if (network === "signet") return `https://mempool.space/signet/tx/${txid}`;
  return null; // regtest: no public explorer
}

/**
 * The version the snapshot claims inside its own text. Informational only: anyone who could write
 * a row could write this, so verification never trusts it (see `anchorVerdict`).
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

type AnchorFields = { status: string; txid?: string | null; contentHash: string; stateSnapshot?: string | null; snapshotVersion?: number | null };

/** What can be said about an anchor row on its own, without the list's current state. */
export type AnchorRecordCheck = { recordValid: boolean; simulated: boolean; legacy: boolean; snapshotMatches: boolean };

export type AnchorVerdict = AnchorRecordCheck & { valid: boolean; stateChanged: boolean };

/**
 * Whether an anchor row is a genuine, server-written, on-chain record.
 *   - `simulated`: the txid came from SIMULATE_BITCOIN_ANCHOR. Such an anchor is never `recordValid`.
 *   - `legacy`: the row's `snapshotVersion` is not the current one. Only `createAnchorRecordInternal`
 *     writes that column, and it did not exist while anchors could be written from outside the server
 *     (2026-02-07 to 2026-10-08), so a row from then cannot claim it. The version inside the snapshot
 *     text is never trusted. A legacy anchor is never `recordValid`.
 *   - `snapshotMatches`: SHA-256 of the stored snapshot equals `contentHash`. Required for `recordValid`.
 *   - `recordValid`: inscribed or confirmed, with a real 64-hex txid, current format, and a matching snapshot.
 *     It does not check the transaction on chain.
 * The provenance panel uses this to decide whether it may call an anchor "on Bitcoin".
 */
export async function checkAnchorRecord(anchor: AnchorFields): Promise<AnchorRecordCheck> {
  const simulated = isSimulatedTxid(anchor.txid);
  const legacy = anchor.snapshotVersion !== SNAPSHOT_VERSION;
  const snapshotMatches = !!anchor.stateSnapshot && (await sha256Hex(anchor.stateSnapshot)) === anchor.contentHash.toLowerCase();
  const onChain = (anchor.status === "inscribed" || anchor.status === "confirmed") && realTxid(anchor.txid) !== null;
  return { recordValid: onChain && !simulated && !legacy && snapshotMatches, simulated, legacy, snapshotMatches };
}

/**
 * How verification reports an anchor against the list's current hash.
 *   - `recordValid`, `simulated`, `legacy`, `snapshotMatches`: see `checkAnchorRecord`.
 *   - `stateChanged`: the list no longer matches what was anchored, or the anchor has no trustworthy
 *     snapshot to compare with (legacy, or its snapshot does not hash to `contentHash`).
 *   - `valid`: the anchor proves the list as it is now: `recordValid` and not `stateChanged`.
 *     `valid: true` therefore never comes with `stateChanged: true`. A genuine anchor of an earlier
 *     state is `recordValid: true, valid: false, stateChanged: true`.
 */
export async function anchorVerdict(anchor: AnchorFields, currentHash: string): Promise<AnchorVerdict> {
  const record = await checkAnchorRecord(anchor);
  const stateChanged = record.legacy || !record.snapshotMatches || currentHash.toLowerCase() !== anchor.contentHash.toLowerCase();
  return { ...record, valid: record.recordValid && !stateChanged, stateChanged };
}
