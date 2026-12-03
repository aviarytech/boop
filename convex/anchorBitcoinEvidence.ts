"use node";

import { createBitcoinCoreContentValidator, digestBytes, type SatSnapshot } from "@originals/sdk";
import { v } from "convex/values";
import { ANCHOR_CONFIRMATIONS, ANCHOR_MEDIA_TYPE, anchorCommitment, bitcoinTxid } from "../shared/anchorEvidence";
import { internalAction } from "./_generated/server";

/** Read-only regtest verifier. Core must index the reveal transaction and validate its active chain. */
export async function readBitcoinEvidence(
  anchor: { txid: string; inscriptionId: string; hash: string; version: number },
  options: Parameters<typeof createBitcoinCoreContentValidator>[0],
): Promise<"verified" | "pending" | "unverifiable"> {
  const { txid, inscriptionId, hash, version } = anchor;
  if (!bitcoinTxid(txid) || inscriptionId !== `${txid}i0`) return "unverifiable";
  try {
    const validateContent = createBitcoinCoreContentValidator(options);
    const headers = new Headers({ "Content-Type": "application/json" });
    if (options.rpcAuth) {
      headers.set("Authorization", "Basic " + Buffer.from(`${options.rpcAuth.username}:${options.rpcAuth.password}`).toString("base64"));
    }

    async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
      const response = await (options.fetchImpl ?? fetch)(options.endpoint, {
        method: "POST", headers, redirect: "error", cache: "no-store",
        body: JSON.stringify({ jsonrpc: "2.0", id: method, method, params }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("Bitcoin evidence unavailable");
      const body = await response.json();
      if (body.error || body.result == null) throw new Error("Bitcoin evidence unavailable");
      return body.result as T;
    }

    const { chain } = await rpc<{ chain: string }>("getblockchaininfo");
    if (chain !== "regtest") return "unverifiable";
    const tx = await rpc<{ txid: string; blockhash?: string }>("getrawtransaction", [txid, true]);
    if (tx.txid !== txid) return "unverifiable";
    if (!tx.blockhash) return "pending";
    if (!bitcoinTxid(tx.blockhash)) return "unverifiable";
    const block = await rpc<{ height: number; confirmations: number }>("getblockheader", [tx.blockhash]);
    if (!Number.isSafeInteger(block.height) || block.height < 0 || !Number.isSafeInteger(block.confirmations)) return "unverifiable";
    if (block.confirmations < ANCHOR_CONFIRMATIONS) return "pending";
    if (await rpc<string>("getblockhash", [block.height]) !== tx.blockhash) return "pending";

    const bytes = new TextEncoder().encode(anchorCommitment(hash, version));
    // The SDK content validator uses only the publications array. This is a request
    // for the exact reveal witness in the active block, with no sat ownership claim.
    const publications: SatSnapshot["publications"] = [{
      id: inscriptionId, revealTxid: txid, network: "regtest", sat: "",
      confirmed: true,
      creation: { blockHash: tx.blockhash, height: block.height, transactionIndex: 0, inscriptionIndex: 0 },
      body: { status: "complete", mediaType: ANCHOR_MEDIA_TYPE, bytes, metadata: null },
    }];
    const [evidence] = await validateContent({ publications } as SatSnapshot, [inscriptionId]);
    if (evidence?.mediaType !== ANCHOR_MEDIA_TYPE || evidence.contentDigest !== digestBytes(bytes)) return "unverifiable";

    const active = await rpc<{ confirmations: number }>("getblockheader", [tx.blockhash]);
    return Number.isSafeInteger(active.confirmations) && active.confirmations >= ANCHOR_CONFIRMATIONS &&
      await rpc<string>("getblockhash", [block.height]) === tx.blockhash ? "verified" : "pending";
  } catch {
    return "unverifiable";
  }
}

export const verify = internalAction({
  args: { txid: v.string(), inscriptionId: v.string(), hash: v.string(), version: v.number() },
  handler: async (_ctx, anchor): Promise<"verified" | "pending" | "unverifiable"> => {
    const endpoint = process.env.BITCOIN_VERIFY_RPC_URL;
    if (!endpoint) return "unverifiable";
    const username = process.env.BITCOIN_VERIFY_RPC_USER;
    const password = process.env.BITCOIN_VERIFY_RPC_PASSWORD;
    return readBitcoinEvidence(anchor, { endpoint, rpcAuth: username && password ? { username, password } : undefined, maxRequests: 1 });
  },
});
