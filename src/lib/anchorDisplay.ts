/**
 * What the provenance panel may say about a Bitcoin anchor row.
 *
 * A row's stored status and txid shape are not enough to call it "on Bitcoin": a legacy row, or one
 * written while the anchor mutations were public, can carry `status: "inscribed"` and a 64-hex txid.
 * The panel says "Inscribed", "Confirmed" or "Anchored to Bitcoin" only for a row that passes the
 * same record check verification uses (`checkAnchorRecord`).
 */
import { checkAnchorRecord, isSimulatedTxid, SNAPSHOT_VERSION, type AnchorRecordCheck } from "../../convex/lib/anchorSnapshot";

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
  | "inscribed"
  | "confirmed";

/** The state to show for an anchor row, given its record check (undefined while it runs). */
export function anchorDisplayState(anchor: Pick<AnchorRow, "status" | "txid">, check: AnchorRecordCheck | undefined): AnchorDisplayState {
  if (isSimulatedTxid(anchor.txid)) return "simulated";
  if (anchor.status === "pending" || anchor.status === "failed") return anchor.status;
  if (!check) return "checking";
  if (check.recordValid) return anchor.status;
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
  return "Anchor recorded, not verified";
}

/** Identifies the fields a record check depends on, so a changed row is checked again. */
export function anchorCheckKey(anchor: AnchorRow & { _id: string }): string {
  return JSON.stringify([anchor._id, anchor.status, anchor.txid ?? null, anchor.contentHash, anchor.snapshotVersion ?? null, anchor.stateSnapshot ?? null]);
}

/**
 * Record checks for a set of anchor rows, keyed by `anchorCheckKey`.
 * A check that cannot run (no `crypto.subtle` on a plain-HTTP origin) counts as failed, so the row
 * shows as unverified instead of "checking" forever.
 */
export async function checkAnchorRows(
  anchors: readonly (AnchorRow & { _id: string })[],
  check: (anchor: AnchorRow) => Promise<AnchorRecordCheck> = checkAnchorRecord,
): Promise<Record<string, AnchorRecordCheck>> {
  const entries = await Promise.all(anchors.map(async (a) => {
    let result: AnchorRecordCheck;
    try {
      result = await check(a);
    } catch {
      result = { recordValid: false, simulated: isSimulatedTxid(a.txid), legacy: a.snapshotVersion !== SNAPSHOT_VERSION, snapshotMatches: false };
    }
    return [anchorCheckKey(a), result] as const;
  }));
  return Object.fromEntries(entries);
}
