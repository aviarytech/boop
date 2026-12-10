/**
 * What the provenance panel may say about a Bitcoin anchor row.
 *
 * A row's stored status and txid shape are not enough to call it "on Bitcoin": a legacy row, or one
 * written while the anchor mutations were public, can carry `status: "inscribed"` and a 64-hex txid.
 * The panel says "Inscribed", "Confirmed" or "Anchored to Bitcoin" only for a row that passes the
 * same record check verification uses (`checkAnchorRecord`).
 */
import { checkAnchorRecord, isSimulatedTxid, realTxid, SNAPSHOT_VERSION, type AnchorRecordCheck } from "../../convex/lib/anchorSnapshot";

/** A record check, or a note that it could not run here (no `crypto.subtle` on a plain-HTTP origin). */
export type AnchorRowCheck = AnchorRecordCheck & { unavailable?: boolean };

export type AnchorRow = {
  status: "pending" | "inscribed" | "confirmed" | "failed";
  txid?: string | null;
  contentHash: string;
  stateSnapshot?: string | null;
  snapshotVersion?: number | null;
};

export type AnchorDisplayState =
  | "pending"
  | "failed"
  | "simulated"
  /** Claims inscribed or confirmed; the record check has not finished. */
  | "checking"
  /** Claims inscribed or confirmed in an older format that cannot be verified. */
  | "unverified-legacy"
  /** Claims inscribed or confirmed; the record check rejected it. */
  | "unverified"
  /** Claims inscribed or confirmed and passes every check that can run, but the hash cannot be checked here (plain HTTP). */
  | "unchecked"
  | "inscribed"
  | "confirmed";

/** The state to show for an anchor row, given its record check (undefined while it runs). */
export function anchorDisplayState(anchor: Pick<AnchorRow, "status" | "txid">, check: AnchorRowCheck | undefined): AnchorDisplayState {
  if (isSimulatedTxid(anchor.txid)) return "simulated";
  if (anchor.status === "pending" || anchor.status === "failed") return anchor.status;
  if (!check) return "checking";
  if (check.recordValid) return anchor.status;
  if (check.unavailable) return "unchecked";
  return check.legacy ? "unverified-legacy" : "unverified";
}

/** Only these states may be described as being on Bitcoin, or link to a block explorer. */
export function isShownOnBitcoin(state: AnchorDisplayState): boolean {
  return state === "inscribed" || state === "confirmed";
}

/** Timeline label for an anchor's inscription event. */
export function anchoredEventLabel(state: AnchorDisplayState): string {
  if (state === "simulated") return "Simulated anchor (not on Bitcoin)";
  if (isShownOnBitcoin(state)) return "Anchored to Bitcoin";
  if (state === "checking") return "Anchor recorded (checking)";
  if (state === "unchecked") return "Anchor recorded (couldn't check on this connection)";
  return "Anchor recorded, not verified";
}

/** Badge text for the states that say nothing about Bitcoin. */
export function anchorStateLabel(state: AnchorDisplayState): string {
  const labels: Record<AnchorDisplayState, string> = {
    simulated: "Simulated, not on Bitcoin",
    checking: "Checking",
    "unverified-legacy": "Unverified (older format)",
    unverified: "Unverified",
    unchecked: "Couldn't check on this connection",
    pending: "Pending",
    inscribed: "Inscribed",
    failed: "Failed",
    confirmed: "Confirmed",
  };
  return labels[state];
}

/** Identifies the fields a record check depends on, so a changed row is checked again. */
export function anchorCheckKey(anchor: AnchorRow & { _id: string }): string {
  return JSON.stringify([anchor._id, anchor.status, anchor.txid ?? null, anchor.contentHash, anchor.snapshotVersion ?? null, anchor.stateSnapshot ?? null]);
}

/**
 * Record checks for a set of anchor rows, keyed by `anchorCheckKey`.
 *
 * Without `crypto.subtle` (a plain-HTTP origin) the snapshot hash cannot be checked. A row then still
 * fails on everything that needs no hashing (legacy format, txid shape, missing snapshot); one that
 * passes all of that is marked `unavailable` and shows "Couldn't check on this connection", never as
 * on Bitcoin. A check that throws for any other reason counts as failed, so the row is unverified
 * instead of "checking" forever.
 */
export async function checkAnchorRows(
  anchors: readonly (AnchorRow & { _id: string })[],
  check: (anchor: AnchorRow) => Promise<AnchorRecordCheck> = checkAnchorRecord,
  canHash: boolean = !!globalThis.crypto?.subtle,
): Promise<Record<string, AnchorRowCheck>> {
  const entries = await Promise.all(anchors.map(async (a) => {
    const simulated = isSimulatedTxid(a.txid);
    const legacy = a.snapshotVersion !== SNAPSHOT_VERSION;
    const rejected: AnchorRowCheck = { recordValid: false, simulated, legacy, snapshotMatches: false };
    let result: AnchorRowCheck;
    if (!canHash) {
      const onChain = (a.status === "inscribed" || a.status === "confirmed") && realTxid(a.txid) !== null;
      result = onChain && !simulated && !legacy && !!a.stateSnapshot ? { ...rejected, unavailable: true } : rejected;
    } else {
      try {
        result = await check(a);
      } catch {
        result = rejected;
      }
    }
    return [anchorCheckKey(a), result] as const;
  }));
  return Object.fromEntries(entries);
}
