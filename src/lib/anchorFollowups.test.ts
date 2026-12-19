/**
 * Follow-ups to PR #319 (Loupe's re-check at 573d009):
 *   1. the provenance panel never shows an anchor verification rejects as on Bitcoin;
 *   2. re-saving a note with identical text does not change the anchor hash;
 *   3. `valid: true` never comes with `stateChanged: true`.
 */
import { describe, expect, test } from "bun:test";
import { anchorVerdict, buildCanonicalState, checkAnchorRecord, hashCanonicalState, sha256Hex } from "../../convex/lib/anchorSnapshot";
import { anchorCheckKey, anchorDisplayState, anchoredEventLabel, checkAnchorRows, isShownOnBitcoin, type AnchorDisplayState } from "./anchorDisplay";

const realTxid = "ab".repeat(32);
const simTxid = "signet:0123456789abcdef:1700000000000";
const list = { _id: "l1", assetDid: "did:vh:QmList", name: "Groceries", ownerDid: "did:vh:QmOwner", createdAt: 1 };
const milk = { _id: "i1", name: "Milk", checked: false, createdByDid: "did:vh:QmOwner", createdAt: 2, order: 1 };
const snapshot = buildCanonicalState(list as never, [milk] as never);

async function genuineRow(status: "inscribed" | "confirmed" = "inscribed") {
  return { _id: "a1", status, txid: realTxid, contentHash: await sha256Hex(snapshot), stateSnapshot: snapshot, snapshotVersion: 3 } as const;
}

describe("1: the panel shows an anchor as on Bitcoin only when its record check passes", () => {
  test("a genuine v3 row shows its stored status", async () => {
    for (const status of ["inscribed", "confirmed"] as const) {
      const row = await genuineRow(status);
      const state = anchorDisplayState(row, await checkAnchorRecord(row));
      expect(state).toBe(status);
      expect(isShownOnBitcoin(state)).toBe(true);
      expect(anchoredEventLabel(state)).toBe("Anchored to Bitcoin");
    }
  });

  test("Loupe's repro (the e2e fixture row): 64-hex txid, no v3 column, no snapshot, zero hash", async () => {
    const row = { _id: "a1", status: "inscribed" as const, txid: realTxid, contentHash: "0".repeat(64) };
    const state = anchorDisplayState(row, await checkAnchorRecord(row));
    expect(state).toBe("unverified-legacy");
    expect(isShownOnBitcoin(state)).toBe(false);
    expect(anchoredEventLabel(state)).toBe("Anchor recorded, not verified");
  });

  test("every way a claimed-on-chain row can fail the check is unverified, never on Bitcoin", async () => {
    const ok = await genuineRow("confirmed");
    const bad: Record<string, Record<string, unknown>> = {
      "no snapshotVersion column": { snapshotVersion: undefined },
      "snapshotVersion 2": { snapshotVersion: 2 },
      "snapshot does not hash to contentHash": { stateSnapshot: '{"version":3}' },
      "contentHash swapped": { contentHash: "f".repeat(64) },
      "no snapshot": { stateSnapshot: undefined },
      "no txid": { txid: undefined },
    };
    for (const [why, change] of Object.entries(bad)) {
      const row = { ...ok, ...change } as typeof ok;
      const state = anchorDisplayState(row, await checkAnchorRecord(row));
      expect({ why, onBitcoin: isShownOnBitcoin(state), unverified: state.startsWith("unverified") }).toEqual({ why, onBitcoin: false, unverified: true });
    }
  });

  test("before the check finishes a claimed-on-chain row is 'checking', not on Bitcoin", async () => {
    const row = await genuineRow();
    expect(anchorDisplayState(row, undefined)).toBe("checking");
    expect(isShownOnBitcoin("checking")).toBe(false);
    expect(anchoredEventLabel("checking")).not.toMatch(/Bitcoin/);
  });

  test("simulated, pending and failed rows keep their own states whatever the check says", async () => {
    const row = await genuineRow();
    const check = await checkAnchorRecord(row);
    expect(anchorDisplayState({ ...row, txid: simTxid }, check)).toBe("simulated");
    expect(anchorDisplayState({ ...row, status: "pending" as never }, check)).toBe("pending");
    expect(anchorDisplayState({ ...row, status: "failed" as never }, check)).toBe("failed");
    for (const state of ["simulated", "pending", "failed", "unverified", "unverified-legacy"] as AnchorDisplayState[]) {
      expect(isShownOnBitcoin(state)).toBe(false);
      expect(anchoredEventLabel(state)).not.toBe("Anchored to Bitcoin");
    }
  });

  test("a check that cannot run (no crypto.subtle on plain HTTP) shows unverified, not 'checking' forever", async () => {
    const row = await genuineRow();
    const legacyRow = { ...row, _id: "a2", snapshotVersion: undefined };
    const throws = async () => { throw new TypeError("crypto.subtle is undefined"); };
    const checks = await checkAnchorRows([row, legacyRow], throws);
    expect(anchorDisplayState(row, checks[anchorCheckKey(row)])).toBe("unverified");
    expect(anchorDisplayState(legacyRow, checks[anchorCheckKey(legacyRow)])).toBe("unverified-legacy");
    expect(anchorDisplayState({ ...row, txid: simTxid }, checks[anchorCheckKey(row)])).toBe("simulated");
  });

  test("checks are keyed by the fields they depend on, so an edited row is checked again", async () => {
    const row = await genuineRow();
    const checks = await checkAnchorRows([row]);
    expect(anchorDisplayState(row, checks[anchorCheckKey(row)])).toBe("inscribed");
    const tampered = { ...row, stateSnapshot: '{"version":3}' };
    expect(checks[anchorCheckKey(tampered)]).toBeUndefined();
    expect(anchorDisplayState(tampered, checks[anchorCheckKey(tampered)])).toBe("checking");
  });
});

describe("2: re-saving a note with identical text keeps the anchor hash", () => {
  const note = { ...list, kind: "note", noteSummary: { excerpt: "hi there", wordCount: 2, updatedAt: 100 } };
  const hash = (l: unknown, body: string | null) => (hashCanonicalState as (...a: unknown[]) => Promise<string>)(l, [], [], body);

  test("only noteSummary.updatedAt changing (what updateNoteBody does on an identical save) leaves the hash alone", async () => {
    const before = await hash(note, "hi there");
    const resaved = await hash({ ...note, noteSummary: { ...note.noteSummary, updatedAt: 200 } }, "hi there");
    expect(resaved).toBe(before);
  });

  test("a real edit still changes it: excerpt, word count, or body text", async () => {
    const before = await hash(note, "hi there");
    expect(await hash({ ...note, noteSummary: { ...note.noteSummary, excerpt: "hi" } }, "hi there")).not.toBe(before);
    expect(await hash({ ...note, noteSummary: { ...note.noteSummary, wordCount: 3 } }, "hi there")).not.toBe(before);
    expect(await hash(note, "hi there!")).not.toBe(before);
  });

  test("verification of a note anchored before an identical re-save is still valid and unchanged", async () => {
    const snap = buildCanonicalState(note as never, [], [], await sha256Hex("hi there"));
    const row = { status: "confirmed", txid: realTxid, contentHash: await sha256Hex(snap), stateSnapshot: snap, snapshotVersion: 3 };
    const current = await hash({ ...note, noteSummary: { ...note.noteSummary, updatedAt: 999 } }, "hi there");
    expect(await anchorVerdict(row, current)).toMatchObject({ valid: true, stateChanged: false });
  });
});

describe("3: valid means the anchor proves the list as it is now", () => {
  test("valid:true never comes with stateChanged:true, across every combination", async () => {
    const ok = await genuineRow("confirmed");
    const other = "f".repeat(64);
    let validSeen = 0;
    for (const status of ["pending", "inscribed", "confirmed", "failed"]) {
      for (const txid of [realTxid, realTxid.toUpperCase(), simTxid, undefined]) {
        for (const snapshotVersion of [3, 2, undefined]) {
          for (const stateSnapshot of [ok.stateSnapshot, '{"version":3}', undefined]) {
            for (const contentHash of [ok.contentHash, ok.contentHash.toUpperCase(), other]) {
              for (const current of [ok.contentHash, other]) {
                const v = await anchorVerdict({ status, txid, snapshotVersion, stateSnapshot, contentHash }, current);
                const at = { status, txid, snapshotVersion, stateSnapshot, contentHash, current };
                // The invariant, and the definition it comes from.
                expect({ at, both: v.valid && v.stateChanged }).toEqual({ at, both: false });
                expect({ at, valid: v.valid }).toEqual({ at, valid: v.recordValid && !v.stateChanged });
                if (v.valid) validSeen++;
              }
            }
          }
        }
      }
    }
    expect(validSeen).toBeGreaterThan(0); // the grid does reach the valid case
  });

  test("a genuine anchor of an earlier state: recordValid, not valid, stateChanged", async () => {
    const row = await genuineRow("confirmed");
    expect(await anchorVerdict(row, "f".repeat(64))).toMatchObject({ valid: false, recordValid: true, stateChanged: true });
  });

  test("an uppercase contentHash on a genuine row is the same hash: valid, not changed", async () => {
    const row = await genuineRow("confirmed");
    expect(await anchorVerdict({ ...row, contentHash: row.contentHash.toUpperCase() }, row.contentHash)).toMatchObject({ valid: true, stateChanged: false });
  });
});
