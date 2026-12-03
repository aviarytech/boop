export type AnchorEvidenceStatus = "verified" | "pending" | "simulated" | "unverifiable" | "failed";

export const ANCHOR_CONFIRMATIONS = 6;
export const ANCHOR_MEDIA_TYPE = "application/vnd.boop.anchor+json";

export function bitcoinTxid(txid: string | undefined): txid is string {
  return /^[0-9a-f]{64}$/.test(txid ?? "");
}

export function anchorCommitment(hash: string, version: number) {
  return JSON.stringify({ schema: "boop.bitcoin-anchor", sha256: hash, snapshotVersion: version, version: 1 });
}

export function isSimulatedTxid(txid: string | undefined | null): boolean {
  return txid?.startsWith("signet:") ?? false;
}

export function anchorEvidenceStatus(anchor: { status: string; txid?: string }): AnchorEvidenceStatus {
  if (isSimulatedTxid(anchor.txid)) return "simulated";
  if (anchor.status === "failed") return "failed";
  if (anchor.status === "pending") return "pending";
  return "unverifiable";
}

export function anchorExplorerUrl(anchor: { network?: string; txid?: string }) {
  if (!bitcoinTxid(anchor.txid)) return null;
  if (anchor.network === "mainnet") return `https://mempool.space/tx/${anchor.txid}`;
  if (anchor.network === "signet") return `https://mempool.space/signet/tx/${anchor.txid}`;
  return null;
}
