/**
 * Follow-ups to #319 / #321 (Loupe):
 *   1. the explorer list calls a list "Anchored" only when its confirmed anchor passes the same record
 *      check the provenance panel uses; an anchor the check rejects makes the row "Unverified";
 *   2. on plain HTTP (no `crypto.subtle`) a row that passes every check that can still run says
 *      "Couldn't check on this connection", not "Unverified".
 */
import { describe, expect, test } from "bun:test";
import { buildCanonicalState, sha256Hex } from "../../convex/lib/anchorSnapshot";
import { anchorCheckKey, anchorDisplayState, anchoredEventLabel, anchorStateLabel, checkAnchorRows, isShownOnBitcoin } from "./anchorDisplay";
import { deriveExplorerRows, type DeriveInput } from "./explorer";

const realTxid = "ab".repeat(32);
const otherTxid = "cd".repeat(32);
const simTxid = "signet:0123456789abcdef:1700000000000";
const list = { _id: "l1", assetDid: "did:vh:QmList", name: "Groceries", ownerDid: "did:vh:QmOwner", createdAt: 1 };
const snapshot = buildCanonicalState(list as never, []);

async function genuine(status: "inscribed" | "confirmed", id = "a1", txid = realTxid) {
  return { _id: id, status, txid, contentHash: await sha256Hex(snapshot), stateSnapshot: snapshot, snapshotVersion: 3, confirmedAt: 30 } as const;
}

function input(anchors: unknown[]): DeriveInput {
  return {
    lists: [{ _id: "l1", _creationTime: 1, name: "Groceries", ownerDid: "did:vh:QmOwner" }],
    sites: [],
    hostnamesBySite: new Map(),
    publicationsByList: new Map(),
    anchorsByList: new Map([["l1", anchors as never]]),
    activitiesByList: new Map(),
    assigneesByList: new Map(),
  };
}

async function listRow(anchors: unknown[]) {
  const rows = await deriveExplorerRows(input(anchors));
  return rows[0];
}

describe("1: the explorer row uses the panel's record check", () => {
  test("a genuine confirmed anchor is Anchored, with its txid", async () => {
    const row = await listRow([await genuine("confirmed")]);
    expect(row.verification).toBe("anchored");
    expect(row.anchorTxId).toBe(realTxid);
  });

  test("Loupe's repro: a confirmed row with a 64-hex txid but no v3 column or snapshot is Unverified, with no txid", async () => {
    const row = await listRow([{ _id: "a1", status: "confirmed", txid: realTxid, contentHash: "0".repeat(64), confirmedAt: 30 }]);
    expect(row.verification).toBe("unverified");
    expect(row.anchorTxId).toBeUndefined();
  });

  test("every way a confirmed row can fail the check is Unverified, never Anchored", async () => {
    const base = await genuine("confirmed");
    const rejected = [
      { ...base, snapshotVersion: 2 },
      { ...base, stateSnapshot: '{"version":3}' },
      { ...base, contentHash: "0".repeat(64) },
    ];
    for (const anchor of rejected) {
      const row = await listRow([anchor]);
      expect(row.verification).toBe("unverified");
      expect(row.anchorTxId).toBeUndefined();
    }
  });

  test("a genuine confirmed anchor beside a rejected one is Anchored with the genuine txid", async () => {
    const forged = { ...(await genuine("confirmed", "a2", otherTxid)), snapshotVersion: undefined, confirmedAt: 99 };
    const row = await listRow([await genuine("confirmed"), forged]);
    expect(row.verification).toBe("anchored");
    expect(row.anchorTxId).toBe(realTxid);
  });

  test("a rejected inscribed row is Unverified, not Pending; a genuine inscribed row is still Pending", async () => {
    const good = await genuine("inscribed");
    expect((await listRow([good])).verification).toBe("pending");
    expect((await listRow([{ ...good, snapshotVersion: undefined }])).verification).toBe("unverified");
  });

  // Loupe on #323, finding 1: a simulated anchor never claimed Bitcoin, so it is not "Unverified" (tampered).
  // Like the panel (isSimulatedTxid), any txid that is not 64 hex counts as simulated.
  test("a simulated inscribed or confirmed anchor leaves the row unmarked, with no txid", async () => {
    const base = await genuine("confirmed");
    for (const [status, txid] of [["inscribed", simTxid], ["confirmed", simTxid], ["confirmed", "not-a-txid"]] as const) {
      const row = await listRow([{ ...base, status, txid }]);
      expect(row.verification).toBe("none");
      expect(row.anchorTxId).toBeUndefined();
    }
  });

  // Loupe on #323, finding 2: the newest real anchor decides between Pending and Unverified.
  test("an older legacy confirmed anchor does not outrank a newer genuine inscribed one", async () => {
    const legacy = { _id: "a0", status: "confirmed", txid: otherTxid, contentHash: "0".repeat(64), confirmedAt: 10, _creationTime: 5 };
    const fresh = { ...(await genuine("inscribed")), _creationTime: 20 };
    expect((await listRow([legacy, fresh])).verification).toBe("pending");
  });

  test("a newer rejected anchor is not hidden behind an older pending one", async () => {
    const pending = { _id: "a0", status: "pending", contentHash: "0".repeat(64), _creationTime: 5 };
    const forged = { ...(await genuine("confirmed")), snapshotVersion: undefined, _creationTime: 20 };
    const row = await listRow([pending, forged]);
    expect(row.verification).toBe("unverified");
    expect(row.anchorTxId).toBeUndefined();
  });

  test("a simulated anchor newer than a rejected one does not clear the Unverified mark", async () => {
    const forged = { ...(await genuine("confirmed")), snapshotVersion: undefined, _creationTime: 5 };
    const sim = { ...(await genuine("inscribed", "a2", simTxid)), _creationTime: 20 };
    expect((await listRow([forged, sim])).verification).toBe("unverified");
  });

  test("a pending anchor is Pending, a failed one leaves the row unmarked", async () => {
    expect((await listRow([{ _id: "a1", status: "pending", contentHash: "0".repeat(64) }])).verification).toBe("pending");
    expect((await listRow([{ _id: "a1", status: "failed", contentHash: "0".repeat(64) }])).verification).toBe("none");
  });
});

describe("2: on plain HTTP a row that passes every check that can run says it couldn't be checked", () => {
  const noSubtle = false;

  test("a genuine v3 row is 'unchecked', labelled \"Couldn't check on this connection\", never on Bitcoin", async () => {
    const row = await genuine("confirmed");
    const checks = await checkAnchorRows([row], undefined, noSubtle);
    const state = anchorDisplayState(row, checks[anchorCheckKey(row)]);
    expect(state).toBe("unchecked");
    expect(anchorStateLabel(state)).toBe("Couldn't check on this connection");
    expect(isShownOnBitcoin(state)).toBe(false);
    expect(anchoredEventLabel(state)).not.toMatch(/Bitcoin/);
  });

  test("a row that fails a check that does not need hashing is still Unverified on plain HTTP", async () => {
    const row = await genuine("confirmed");
    const legacy = { ...row, _id: "a2", snapshotVersion: undefined };
    const badTxid = { ...row, _id: "a3", txid: "not-a-txid" };
    const noSnapshot = { ...row, _id: "a4", stateSnapshot: undefined };
    const checks = await checkAnchorRows([legacy, badTxid, noSnapshot], undefined, noSubtle);
    expect(anchorDisplayState(legacy, checks[anchorCheckKey(legacy)])).toBe("unverified-legacy");
    expect(anchorDisplayState(badTxid, checks[anchorCheckKey(badTxid)])).toBe("simulated");
    expect(anchorDisplayState(noSnapshot, checks[anchorCheckKey(noSnapshot)])).toBe("unverified");
  });

  test("with crypto.subtle available nothing changes: genuine is confirmed, a check that throws is Unverified", async () => {
    const row = await genuine("confirmed");
    expect(anchorDisplayState(row, (await checkAnchorRows([row]))[anchorCheckKey(row)])).toBe("confirmed");
    const throws = async () => { throw new Error("boom"); };
    expect(anchorDisplayState(row, (await checkAnchorRows([row], throws))[anchorCheckKey(row)])).toBe("unverified");
    expect(anchorStateLabel("unverified")).toBe("Unverified");
  });
});
