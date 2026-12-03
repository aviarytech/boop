import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareInscriptionOnSat } from "@originals/sdk";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { Transaction, p2wpkh, TEST_NETWORK } from "@scure/btc-signer";
import { base64, hex } from "@scure/base";
import { readBitcoinEvidence } from "../convex/anchorBitcoinEvidence.ts";
import { anchorCommitment, anchorExplorerUrl, ANCHOR_MEDIA_TYPE } from "../shared/anchorEvidence.ts";

const version = 4;
const hash = "ba".repeat(32);
const block = "cd".repeat(32);
const key = new Uint8Array(32).fill(7);
const payment = p2wpkh(secp256k1.getPublicKey(key), { ...TEST_NETWORK, bech32: "bcrt" });
const prepared = await prepareInscriptionOnSat({
  network: "regtest",
  fundingUtxos: [{
    txid: "ef".repeat(32), vout: 0, value: 100_000,
    scriptPubKey: hex.encode(payment.script), address: payment.address, inscriptions: [],
  }],
  provider: { getFirstSatOfOutput: async () => "12345" },
  satSigner: {
    async signAndFinalizeCommitPsbt(psbt) {
      const tx = Transaction.fromPSBT(base64.decode(psbt), { allowUnknownOutputs: true });
      tx.sign(key);
      tx.finalize();
      return hex.encode(tx.extract());
    },
  },
  changeAddress: payment.address,
  feeRate: 1,
  buildContent: async () => ({
    content: new TextEncoder().encode(anchorCommitment(hash, version)), contentType: ANCHOR_MEDIA_TYPE,
  }),
});
const proof = { hash, version, txid: prepared.revealTxId, inscriptionId: prepared.inscriptionId };

function core({ confirmations = 6, after = confirmations, reorg = false, raw = prepared.revealTxHex } = {}) {
  let checks = 0;
  let headers = 0;
  return {
    endpoint: "http://127.0.0.1:18443",
    async fetchImpl(_url, req) {
      const { method, params } = JSON.parse(req.body);
      switch (method) {
        case "getblockchaininfo": return Response.json({ result: { chain: "regtest" } });
        case "getblockhash": return Response.json({ result: reorg && ++checks > 1 ? "ab".repeat(32) : block });
        case "getblockheader": return Response.json({ result: { height: 100, confirmations: ++headers === 1 ? confirmations : after } });
        case "getrawtransaction":
          assert.equal(params[0], proof.txid);
          if (params[1] === true) return Response.json({ result: { txid: proof.txid, blockhash: block } });
          assert.deepEqual(params, [proof.txid, 0, block]);
          return Response.json({ result: raw });
        default: throw new Error(`Unexpected RPC: ${method}`);
      }
    },
  };
}

test("reads the reveal commitment from actual witness bytes via read-only Core calls", async () => {
  assert.equal(await readBitcoinEvidence(proof, core()), "verified");
  assert.equal(await readBitcoinEvidence({ ...proof, hash: "00".repeat(32) }, core()), "unverifiable");
  assert.equal(await readBitcoinEvidence(proof, core({ raw: prepared.signedCommitHex })), "unverifiable");
  assert.equal(await readBitcoinEvidence({ ...proof, inscriptionId: "" }, core()), "unverifiable");
});

test("requires six confirmations and rechecks the active block after reading the witness", async () => {
  assert.equal(await readBitcoinEvidence(proof, core({ confirmations: 5 })), "pending");
  assert.equal(await readBitcoinEvidence(proof, core({ after: -1 })), "pending");
  assert.equal(await readBitcoinEvidence(proof, core({ reorg: true })), "pending");
  assert.equal(await readBitcoinEvidence(proof, { ...core(), fetchImpl: async () => Response.error() }), "unverifiable");
});

test("explorer links require real transaction syntax and use the stored network", () => {
  const txid = proof.txid;
  assert.equal(anchorExplorerUrl({ network: "signet", txid }), `https://mempool.space/signet/tx/${txid}`);
  assert.equal(anchorExplorerUrl({ network: "mainnet", txid }), `https://mempool.space/tx/${txid}`);
  for (const network of ["signet", "mainnet", "regtest", undefined]) {
    assert.equal(anchorExplorerUrl({ network, txid: "signet:demo:1" }), null);
    assert.equal(anchorExplorerUrl({ network, txid: "malformed" }), null);
  }
  assert.equal(anchorExplorerUrl({ network: "regtest", txid }), null);
  assert.equal(anchorExplorerUrl({ txid }), null);
});
