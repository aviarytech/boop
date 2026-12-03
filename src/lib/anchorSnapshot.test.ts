import { describe, expect, test } from "bun:test";
import { buildAnchorSnapshot, buildCanonicalState, canonicalJson, inspectAnchorSnapshot, isSimulatedTxid, snapshotHash } from "../../convex/lib/anchorSnapshot";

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
});

describe("version 4 checklist snapshots", () => {
  const data = {
    list,
    items: [item("i2", "Eggs"), item("i1", "Milk")],
    tags: [{ _id: "tag" as never, name: "Urgent", color: "red" }],
    assignments: [{ itemId: "i1" as never, assigneeDid: "did:example:one" }],
    actionRecords: [{
      _id: "record" as never, itemId: "i1" as never, digest: "digest",
      signature: "signature", verificationMethod: "did:example:one#key",
    }],
  };

  test("binds item content, assignments, and signed action references independent of row order", async () => {
    const saved = buildAnchorSnapshot(data);
    const hash = await snapshotHash(saved);
    expect(JSON.parse(saved)).toMatchObject({
      schema: "boop.bitcoin-snapshot", version: 4,
      items: [{ id: "i1", name: "Milk", assignees: ["did:example:one"] }, { id: "i2" }],
      actionRecords: [{ digest: "digest", signature: "signature" }],
    });
    expect(buildAnchorSnapshot({ ...data, items: [...data.items].reverse() })).toBe(saved);
    for (const changed of [
      { ...data, items: [item("i2", "Eggs"), item("i1", "Oat milk")] },
      { ...data, assignments: [] },
      { ...data, tags: [{ ...data.tags[0], name: "Renamed tag" }] },
      { ...data, actionRecords: [{ ...data.actionRecords[0], digest: "changed" }] },
    ]) {
      expect(await snapshotHash(buildAnchorSnapshot(changed))).not.toBe(hash);
    }
  });

  test("rebuilds v3 and v4 independently, and treats legacy or damaged bytes as unavailable", async () => {
    const saved = buildAnchorSnapshot(data);
    const previous = buildCanonicalState(data.list, data.items);
    const legacy = '{"version":2,"list":{}}';
    for (const bytes of [saved, previous]) {
      const contentHash = await snapshotHash(bytes);
      expect(await inspectAnchorSnapshot({ stateSnapshot: bytes, contentHash }, data)).toMatchObject({
        integrity: true, stateChanged: false, currentHash: contentHash,
      });
      const changed = { ...data, items: [item("i1", "Milk", true)] };
      expect(await inspectAnchorSnapshot({ stateSnapshot: bytes, contentHash }, changed)).toMatchObject({
        integrity: true, stateChanged: true,
      });
    }
    const contentHash = await snapshotHash(saved);
    expect(await inspectAnchorSnapshot({ stateSnapshot: saved + " ", contentHash }, data))
      .toMatchObject({ integrity: false, stateChanged: null });
    expect(await inspectAnchorSnapshot({ stateSnapshot: legacy, contentHash: await snapshotHash(legacy) }, data))
      .toMatchObject({ integrity: false, stateChanged: null });
  });
});
