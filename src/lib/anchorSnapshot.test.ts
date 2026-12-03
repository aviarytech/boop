import { describe, expect, test } from "bun:test";
import { buildCanonicalState, canonicalJson, isSimulatedTxid } from "../../convex/lib/anchorSnapshot";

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
