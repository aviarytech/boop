/**
 * PR #319 review (Loupe): the two majors. Both use only exports that existed at 14cb3b8, so they fail
 * there on their assertions.
 */
import { describe, expect, test } from "bun:test";
import { anchorVerdict, buildCanonicalState, hashCanonicalState, sha256Hex } from "../../convex/lib/anchorSnapshot";

const realTxid = "ab".repeat(32);
const list = { _id: "l1", assetDid: "did:vh:QmList", name: "Groceries", ownerDid: "did:vh:QmOwner", createdAt: 1 };
const milk = { _id: "i1", name: "Milk", checked: false, createdByDid: "did:vh:QmOwner", createdAt: 2, order: 1 };

describe("major 1: a forged anchor never verifies", () => {
  test("Loupe's repro: a snapshot that only says version 3, with a hash that is not its SHA-256", async () => {
    const forged = { status: "confirmed", txid: "a".repeat(64), contentHash: "0".repeat(64), stateSnapshot: '{"version":3}' };
    expect((await anchorVerdict(forged, "0".repeat(64))).valid).toBe(false);
  });

  test("a self-consistent v3 snapshot is still not valid without the server-written snapshotVersion column", async () => {
    // Anyone who could call the old public mutations could write this: matching hash, version 3 in the text.
    const snapshot = buildCanonicalState(list as never, [milk] as never);
    const hash = await sha256Hex(snapshot);
    const row = { status: "confirmed", txid: realTxid, contentHash: hash, stateSnapshot: snapshot };
    expect(await anchorVerdict(row, hash)).toMatchObject({ valid: false, legacy: true, stateChanged: true });
  });

  test("with the column set, the stored snapshot must hash to contentHash", async () => {
    const snapshot = buildCanonicalState(list as never, [milk] as never);
    const hash = await sha256Hex(snapshot);
    const other = await sha256Hex(`${snapshot} `);
    const ok = { status: "confirmed", txid: realTxid, contentHash: hash, stateSnapshot: snapshot, snapshotVersion: 3 };
    expect(await anchorVerdict(ok as never, hash)).toMatchObject({ valid: true, stateChanged: false });
    // Snapshot swapped for different bytes, hash left alone.
    expect(await anchorVerdict({ ...ok, stateSnapshot: '{"version":3}' } as never, hash)).toMatchObject({ valid: false, stateChanged: true });
    // Hash swapped, snapshot left alone; the list's current hash equals the forged hash.
    expect(await anchorVerdict({ ...ok, contentHash: other } as never, other)).toMatchObject({ valid: false, stateChanged: true });
    // No snapshot at all.
    expect((await anchorVerdict({ ...ok, stateSnapshot: undefined } as never, hash)).valid).toBe(false);
  });
});

describe("major 2: the hash covers every content field", () => {
  const fullItem = {
    ...milk, description: "2L", dueDate: 9, priority: "low", url: "https://example.com/a", parentId: "i0",
    attachments: [{ key: "k1", contentType: "image/png", size: 10, sha256: "1".repeat(64) }],
    recurrence: { frequency: "weekly", interval: 1 }, tags: ["t1"], assigneeDid: "did:vh:QmA", groceryAisle: "dairy",
  };
  const fullList = {
    ...list, kind: "note", categoryId: "c1", noteSummary: { excerpt: "hi", wordCount: 1, updatedAt: 3 },
    customAisles: [{ id: "a1", name: "Dairy", emoji: "🥛", order: 1 }],
  };

  test("each item field changes the hash", async () => {
    const base = await hashCanonicalState(fullList as never, [fullItem] as never);
    const changes: Record<string, unknown> = {
      url: "https://example.com/b",
      parentId: "i8",
      attachments: [{ key: "k1", contentType: "image/png", size: 10, sha256: "2".repeat(64) }],
      recurrence: { frequency: "monthly", interval: 1 },
      tags: ["t1", "t2"],
      assigneeDid: "did:vh:QmB",
      groceryAisle: "bakery",
    };
    for (const [field, value] of Object.entries(changes)) {
      const changed = await hashCanonicalState(fullList as never, [{ ...fullItem, [field]: value }] as never);
      expect({ field, same: changed === base }).toEqual({ field, same: false });
    }
    // Removing a field that was set changes it too.
    for (const field of Object.keys(changes)) {
      const rest: Record<string, unknown> = { ...fullItem };
      delete rest[field];
      expect({ field, same: (await hashCanonicalState(fullList as never, [rest] as never)) === base }).toEqual({ field, same: false });
    }
  });

  test("each list field changes the hash", async () => {
    const base = await hashCanonicalState(fullList as never, [fullItem] as never);
    const changes: Record<string, unknown> = {
      kind: undefined,
      categoryId: "c2",
      noteSummary: { excerpt: "hello", wordCount: 1, updatedAt: 3 },
      customAisles: [{ id: "a1", name: "Milk & eggs", emoji: "🥛", order: 1 }],
    };
    for (const [field, value] of Object.entries(changes)) {
      const changed = await hashCanonicalState({ ...fullList, [field]: value } as never, [fullItem] as never);
      expect({ field, same: changed === base }).toEqual({ field, same: false });
    }
  });

  test("assignee rows (authoritative) change the hash, in any order", async () => {
    const hash = (rows: { itemId: string; assigneeDid: string }[]) =>
      (hashCanonicalState as (...a: unknown[]) => Promise<string>)(list, [milk], rows);
    const none = await hash([]);
    const a = await hash([{ itemId: "i1", assigneeDid: "did:vh:QmA" }]);
    const ab = await hash([{ itemId: "i1", assigneeDid: "did:vh:QmA" }, { itemId: "i1", assigneeDid: "did:vh:QmB" }]);
    const ba = await hash([{ itemId: "i1", assigneeDid: "did:vh:QmB" }, { itemId: "i1", assigneeDid: "did:vh:QmA" }]);
    expect(a).not.toBe(none);
    expect(ab).not.toBe(a);
    expect(ba).toBe(ab);
  });

  test("a note list's body text changes the hash, past the summary excerpt too", async () => {
    const hash = (body: string | null) =>
      (hashCanonicalState as (...a: unknown[]) => Promise<string>)(fullList, [], [], body);
    const short = await hash("hi");
    const longer = await hash("hi, and a second paragraph the excerpt never shows");
    expect(longer).not.toBe(short);
    expect(await hash("")).not.toBe(await hash(null)); // an empty body is not a missing one
    expect(await hash("hi")).toBe(short); // deterministic
  });
});
