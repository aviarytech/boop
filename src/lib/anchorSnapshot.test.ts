import { describe, expect, test } from "bun:test";
import {
  anchorExplorerUrl,
  anchorVerdict,
  compareCodePoints,
  buildCanonicalState,
  canonicalJson,
  hashCanonicalState,
  isSimulatedTxid,
  sha256Hex,
  snapshotVersion,
} from "../../convex/lib/anchorSnapshot";

const list = { _id: "l1", assetDid: "did:vh:QmList", name: "Groceries", ownerDid: "did:vh:QmOwner", createdAt: 1 } as never;
const item = (id: string, name: string, checked = false) => ({ _id: id, name, checked, createdByDid: "did:vh:QmOwner", createdAt: 2, order: 1 }) as never;

describe("anchor snapshot (#281)", () => {
  test("the snapshot holds the list's content, not empty objects", () => {
    const s = JSON.parse(buildCanonicalState(list, [item("i1", "Milk")]));
    expect(s.list).toMatchObject({ id: "l1", name: "Groceries", assetDid: "did:vh:QmList", ownerDid: "did:vh:QmOwner" });
    expect(s.items).toEqual([{ id: "i1", name: "Milk", checked: false, createdByDid: "did:vh:QmOwner", createdAt: 2, order: 1 }]);
    expect(s.version).toBe(3);
  });

  test("the same state always gives the same bytes: no time inside", () => {
    const a = buildCanonicalState(list, [item("i2", "Eggs"), item("i1", "Milk")]);
    const b = buildCanonicalState(list, [item("i1", "Milk"), item("i2", "Eggs")]);
    expect(a).toBe(b);
    expect(a).not.toContain("anchoredAt");
  });

  test("any change to the content changes the bytes", () => {
    const base = buildCanonicalState(list, [item("i1", "Milk")]);
    expect(buildCanonicalState(list, [item("i1", "Oat milk")])).not.toBe(base);
    expect(buildCanonicalState(list, [item("i1", "Milk", true)])).not.toBe(base);
    expect(buildCanonicalState({ ...(list as object), name: "Errands" } as never, [item("i1", "Milk")])).not.toBe(base);
    expect(buildCanonicalState(list, [])).not.toBe(base);
  });

  test("canonical JSON sorts keys at every depth and drops undefined", () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: undefined, x: 2 }], c: "s" } })).toBe('{"a":{"c":"s","d":[3,{"x":2,"z":1}]},"b":1}');
    expect(() => canonicalJson({ n: Number.NaN })).toThrow();
  });

  test("a simulated txid is recognised; a real one is not", () => {
    expect(isSimulatedTxid("signet:0123456789abcdef:1700000000000")).toBe(true);
    expect(isSimulatedTxid("ab".repeat(32))).toBe(false);
    expect(isSimulatedTxid(undefined)).toBe(false);
  });

  test("the same content gives the same hash, whatever the key, field or item order", async () => {
    const listA = { _id: "l1", assetDid: "did:vh:QmList", name: "Groceries", ownerDid: "did:vh:QmOwner", createdAt: 1 };
    const listB = { createdAt: 1, ownerDid: "did:vh:QmOwner", name: "Groceries", assetDid: "did:vh:QmList", _id: "l1" };
    const milkA = { _id: "i1", name: "Milk", checked: true, checkedByDid: "did:vh:QmOwner", checkedAt: 5, createdByDid: "did:vh:QmOwner", createdAt: 2, order: 1, priority: "high", dueDate: 9, description: "2L" };
    const milkB = { description: "2L", dueDate: 9, priority: "high", order: 1, createdAt: 2, createdByDid: "did:vh:QmOwner", checkedAt: 5, checkedByDid: "did:vh:QmOwner", checked: true, name: "Milk", _id: "i1" };
    const eggsA = { _id: "i2", name: "Eggs", checked: false, createdByDid: "did:vh:QmOwner", createdAt: 3, order: 2 };
    const eggsB = { order: 2, createdAt: 3, createdByDid: "did:vh:QmOwner", checked: false, name: "Eggs", _id: "i2" };
    const h1 = await hashCanonicalState(listA as never, [milkA, eggsA] as never);
    const h2 = await hashCanonicalState(listB as never, [eggsB, milkB] as never);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(h2).toBe(h1);
    // Repeated runs agree, and fields outside the snapshot (Convex's _creationTime) do not leak in.
    expect(await hashCanonicalState({ ...listA, _creationTime: 123 } as never, [eggsA, milkA] as never)).toBe(h1);
    // An optional field left undefined hashes the same as one that is absent.
    expect(await hashCanonicalState(listA as never, [milkA, { ...eggsA, description: undefined }] as never)).toBe(h1);
    // Key order inside canonical JSON never changes the hash.
    expect(await sha256Hex(canonicalJson({ a: 1, b: { c: 2, d: [1, 2] } }))).toBe(await sha256Hex(canonicalJson({ b: { d: [1, 2], c: 2 }, a: 1 })));
  });

  test("changing any hashed item field, adding or removing an item, changes the hash", async () => {
    const full = { _id: "i1", name: "Milk", checked: false, createdByDid: "did:vh:QmOwner", createdAt: 2, order: 1, description: "2L", dueDate: 9, priority: "low" };
    const base = await hashCanonicalState(list, [full] as never);
    const changes: Record<string, unknown> = {
      _id: "i9", name: "Oat milk", checked: true, createdByDid: "did:vh:QmOther", checkedByDid: "did:vh:QmOwner", createdAt: 3,
      checkedAt: 4, order: 2, description: "1L", dueDate: 10, priority: "high",
    };
    for (const [field, value] of Object.entries(changes)) {
      expect({ field, same: (await hashCanonicalState(list, [{ ...full, [field]: value }] as never)) === base }).toEqual({ field, same: false });
    }
    expect(await hashCanonicalState(list, [full, item("i2", "Eggs")] as never)).not.toBe(base);
    expect(await hashCanonicalState(list, [])).not.toBe(base);
  });

  describe("verification verdict", () => {
    const v3 = buildCanonicalState(list, [item("i1", "Milk")]);
    const realTxid = "ab".repeat(32);
    const simTxid = "signet:0123456789abcdef:1700000000000";

    test("a simulated anchor is never reported valid, in any status", async () => {
      const hash = await sha256Hex(v3);
      for (const status of ["pending", "inscribed", "confirmed", "failed"]) {
        const verdict = await anchorVerdict({ status, txid: simTxid, contentHash: hash, stateSnapshot: v3, snapshotVersion: 3 }, hash);
        expect(verdict).toMatchObject({ valid: false, simulated: true });
      }
      // Any txid that is not 64 hex digits counts as simulated.
      for (const txid of ["ab".repeat(31), `${realTxid}i0`, "regtest:abc:1"]) {
        expect((await anchorVerdict({ status: "confirmed", txid, contentHash: hash, stateSnapshot: v3, snapshotVersion: 3 }, hash)).valid).toBe(false);
      }
    });

    test("a real, current-format anchor is valid; after the list changes it is recordValid but not valid", async () => {
      const hash = await sha256Hex(v3);
      const row = { contentHash: hash, stateSnapshot: v3, snapshotVersion: 3 };
      expect(await anchorVerdict({ ...row, status: "confirmed", txid: realTxid }, hash)).toEqual({ valid: true, recordValid: true, simulated: false, legacy: false, snapshotMatches: true, stateChanged: false });
      expect(await anchorVerdict({ ...row, status: "inscribed", txid: realTxid }, "f".repeat(64))).toMatchObject({ valid: false, recordValid: true, stateChanged: true });
      // An uppercase txid is the same transaction: lowercased before the check, so not simulated.
      expect(await anchorVerdict({ ...row, status: "confirmed", txid: realTxid.toUpperCase() }, hash)).toMatchObject({ valid: true, simulated: false });
      // Not on chain yet, or no txid: not valid.
      expect((await anchorVerdict({ ...row, status: "pending" }, hash)).valid).toBe(false);
      expect((await anchorVerdict({ ...row, status: "failed", txid: realTxid }, hash)).valid).toBe(false);
      expect((await anchorVerdict({ ...row, status: "inscribed" }, hash)).valid).toBe(false);
    });

    test("an anchor hashed the old (version 2) way is legacy: never valid, always stateChanged", async () => {
      // The exact bytes the pre-fix builder stored: the replacer emptied list and items.
      const v2 = JSON.stringify({ version: 2, list: { id: "l1" }, items: [{ id: "i1" }], anchoredAt: 1700000000000 }, ["anchoredAt", "items", "list", "version"]);
      expect(v2).toBe('{"anchoredAt":1700000000000,"items":[{}],"list":{},"version":2}');
      expect(snapshotVersion(v2)).toBe(2);
      const oldHash = await sha256Hex(v2);
      const current = await sha256Hex(v3);
      expect(await anchorVerdict({ status: "confirmed", txid: realTxid, contentHash: oldHash, stateSnapshot: v2 }, current)).toEqual({ valid: false, recordValid: false, simulated: false, legacy: true, snapshotMatches: true, stateChanged: true });
      // Even if a v2 hash happened to equal the current hash, it is still legacy.
      expect(await anchorVerdict({ status: "confirmed", txid: realTxid, contentHash: current, stateSnapshot: v2 }, current)).toMatchObject({ valid: false, legacy: true, stateChanged: true });
      // Legacy is decided by the server-written column, never by the version inside the snapshot text.
      expect(await anchorVerdict({ status: "confirmed", txid: realTxid, contentHash: current, stateSnapshot: v3 }, current)).toMatchObject({ valid: false, legacy: true });
      expect((await anchorVerdict({ status: "confirmed", txid: realTxid, contentHash: oldHash, stateSnapshot: v2, snapshotVersion: 2 }, current)).legacy).toBe(true);
      expect(snapshotVersion("not json")).toBeNull();
      expect(snapshotVersion(v3)).toBe(3);
    });
  });

  describe("review polish (#319)", () => {
    test("item ids sort by code point, not locale: uppercase before lowercase", () => {
      expect(compareCodePoints("B", "a")).toBeLessThan(0);
      expect(compareCodePoints("a", "B")).toBeGreaterThan(0);
      expect(compareCodePoints("ab", "ab")).toBe(0);
      expect(compareCodePoints("a", "ab")).toBeLessThan(0);
      // Astral characters compare by code point, not by UTF-16 surrogate.
      expect(compareCodePoints("\u{1F600}", "\uFFFF")).toBeGreaterThan(0);
      const s = JSON.parse(buildCanonicalState(list, [item("a1", "Milk"), item("B1", "Eggs")]));
      expect(s.items.map((i: { id: string }) => i.id)).toEqual(["B1", "a1"]);
    });

    test("duplicate item ids give the same bytes whatever the input order", () => {
      const one = item("i1", "Milk");
      const two = item("i1", "Eggs");
      expect(buildCanonicalState(list, [one, two])).toBe(buildCanonicalState(list, [two, one]));
    });

    test("an uppercase 64-hex txid is real, not simulated", () => {
      expect(isSimulatedTxid("AB".repeat(32))).toBe(false);
      expect(isSimulatedTxid("Ab".repeat(32))).toBe(false);
      expect(isSimulatedTxid("signet:ABCDEF:1")).toBe(true);
    });

    test("explorer links follow the anchor's network", () => {
      const txid = "ab".repeat(32);
      expect(anchorExplorerUrl({ txid, network: "signet" })).toBe(`https://mempool.space/signet/tx/${txid}`);
      expect(anchorExplorerUrl({ txid })).toBe(`https://mempool.space/signet/tx/${txid}`);
      expect(anchorExplorerUrl({ txid: txid.toUpperCase(), network: "signet" })).toBe(`https://mempool.space/signet/tx/${txid}`);
      expect(anchorExplorerUrl({ txid, network: "mainnet" })).toBe(`https://mempool.space/tx/${txid}`);
      expect(anchorExplorerUrl({ txid, network: "regtest" })).toBeNull();
      expect(anchorExplorerUrl({ txid: "signet:abc:1", network: "signet" })).toBeNull();
      expect(anchorExplorerUrl({ network: "signet" })).toBeNull();
    });
  });
});
